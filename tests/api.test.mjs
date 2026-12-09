import assert from "node:assert/strict";
import { rig, LOAD, ENV_BASE, NOW } from "./helpers.mjs";
import { verifyAccess } from "../src/finance/auth.js";
import { createD1 } from "./d1.mjs";
import { planImport } from "../src/ledger/importer.js";
import { readFileSync } from "node:fs";

// ---- access control ----
{
  const r = await rig();
  assert.equal((await r.api("GET", "meta", null, { host: "load-profit-bot.example.workers.dev" })).status, 404); // alternate hostname never reaches auth or data
  assert.equal((await r.api("GET", "meta", null, { host: "fin.test.evil.com" })).status, 404);
  assert.equal((await r.api("GET", "meta", null, { token: null })).status, 401);
  assert.equal((await r.api("GET", "meta", null, { token: "a.b.c" })).status, 401);
  const notOwner = await r.signer.sign({ email: "someone@else.com" });
  assert.equal((await r.api("GET", "meta", null, { token: notOwner })).status, 401);
  assert.equal((await r.api("GET", "meta", null, { token: await r.signer.sign({ aud: ["other"] }) })).status, 401);
  assert.equal((await r.api("GET", "meta", null, { token: await r.signer.sign({ exp: 1 }) })).status, 401);
  assert.equal((await r.api("GET", "meta", null, { token: await r.signer.sign({ iss: "https://evil.cloudflareaccess.com" }) })).status, 401);
  const good = await r.signer.sign();
  const tampered = good.slice(0, -4) + (good.endsWith("AAAA") ? "BBBB" : "AAAA");
  assert.equal((await r.api("GET", "meta", null, { token: tampered })).status, 401);
  assert.equal((await r.api("GET", "meta", null, { token: await r.signer.sign({}, { alg: "none" }) })).status, 401);
  assert.equal((await r.api("GET", "meta", null, { headers: { "Cf-Access-Authenticated-User-Email": ENV_BASE.OWNER_EMAIL }, token: null })).status, 401); // a bare email header is not identity
  const ok = await r.api("GET", "meta");
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("Cache-Control"), "no-store");
  assert.equal((await verifyAccess(new Request("https://x"), {}, {})).ok, false); // unconfigured = closed
  assert.equal((await r.api("POST", "expenses", { category: "toll", amount_cents: 100 }, { headers: { Origin: "https://evil.example" } })).status, 403);
}

// ---- ledger flows ----
const r = await rig();
await r.tg("/set mpg 8.5");
await r.tg(LOAD("A1", 870)); await r.tg("2400");
await r.tg(LOAD("B2", 500, "12-07-2026 10:00"));
const week = (await r.api("GET", "period?kind=week&anchor=2026-12-09")).body;
assert.equal(week.week_id, "wk:init");

let sum = (await r.api("GET", "summary?kind=week&anchor=2026-12-09")).body;
assert.equal(sum.totals.revenue_cents, 240000);
assert.equal(sum.totals.rate_pending, 1);
const telegramNet = (await (async () => { await r.tg("/week"); return r.sent.at(-1).match(/Net after deductions (-?\$[\d,.]+)/)[1]; })());
const fmt = (c) => (c < 0 ? "-" : "") + "$" + (Math.abs(c) / 100).toLocaleString("en-US", { minimumFractionDigits: 2 });
assert.equal(fmt(sum.totals.net_cents), telegramNet); // web and Telegram share one aggregation

const loads = (await r.api("GET", "loads?kind=week&anchor=2026-12-09")).body;
assert.equal(loads.total, 2);
const b2 = loads.items.find((l) => l.load_ref === "B2");
assert.deepEqual(b2.pending, ["Rate pending"]);
assert.equal(b2.fuel_basis, "mileage");
const a1 = loads.items.find((l) => l.load_ref === "A1");

// fuel estimate replaces the mileage fallback (never both)
const fuelBefore = sum.by_category.fuel;
const fallbackA1 = Math.round((870 / 8.5) * 4.3 * 100);
const fallbackB2 = Math.round((500 / 8.5) * 4.3 * 100);
assert.equal(fuelBefore, fallbackA1 + fallbackB2);
const est = { expected_revision: a1.revision, route_ref: "r1", gallons: 100, price_milli: 4300, price_source: "entered", price_date: "2026-12-09", model_version: "truck-v1", scenario: { weightLb: 55000, mph: 69 }, terrain_quality: "good", loaded_miles: 870, deadhead_miles: 0 };
const saved = await r.api("PUT", `loads/${a1.id}/fuel-estimate`, est);
assert.equal(saved.status, 200, saved.text);
assert.equal(saved.body.cost_cents, 43000);
sum = (await r.api("GET", "summary?kind=week&anchor=2026-12-09")).body;
assert.equal(sum.by_category.fuel, 43000 + fallbackB2);
assert.equal((await r.api("PUT", `loads/${a1.id}/fuel-estimate`, est)).status, 409); // stale revision
const again = await r.api("PUT", `loads/${a1.id}/fuel-estimate`, { ...est, expected_revision: saved.body.load_revision, gallons: 110 });
assert.equal(again.status, 200);
sum = (await r.api("GET", "summary?kind=week&anchor=2026-12-09")).body;
assert.equal(sum.by_category.fuel, 47300 + fallbackB2); // second estimate replaces the first
// historical estimates keep their inputs even after settings change
await r.tg("/set fuel 9");
const detail = (await r.api("GET", `loads/${a1.id}`)).body;
assert.equal(detail.fuel_estimates.length, 2);
assert.equal(detail.fuel_estimates.at(-1).price_milli, 4300);
assert.deepEqual(detail.fuel_estimates[0].scenario, { weightLb: 55000, mph: 69 });
assert.ok(detail.history.some((h) => h.action === "fuel_estimate"));
await r.tg("/set fuel 4.3");
// price missing: gallons stored, cost pending, mileage fallback stays in the totals
const noPrice = await r.api("PUT", `loads/${b2.id}/fuel-estimate`, { ...est, expected_revision: b2.revision, price_milli: undefined, price_source: undefined, price_date: undefined });
assert.equal(noPrice.body.cost_pending, true);
sum = (await r.api("GET", "summary?kind=week&anchor=2026-12-09")).body;
assert.equal(sum.by_category.fuel, 47300 + fallbackB2);

// expenses: estimate then actual replaces it; both visible, one counted
const tollEst = (await r.api("POST", "expenses", { category: "toll", amount_cents: 2000, status: "estimated", load_id: a1.id, idempotency_key: "k1" })).body.entry;
const dup = await r.api("POST", "expenses", { category: "toll", amount_cents: 2000, status: "estimated", load_id: a1.id, idempotency_key: "k1" });
assert.equal(dup.body.duplicate, true);
const tollAct = (await r.api("POST", "expenses", { category: "toll", amount_cents: 2300, status: "actual", load_id: a1.id, supersedes_id: tollEst.id })).body.entry;
sum = (await r.api("GET", "summary?kind=week&anchor=2026-12-09")).body;
assert.equal(sum.by_category.toll, 2300);
const tx = (await r.api("GET", "transactions?kind=week&anchor=2026-12-09&category=toll")).body;
assert.deepEqual(tx.items.map((e) => [e.amount_cents, e.counted]).sort(), [[2000, false], [2300, true]]);
assert.equal((await r.api("POST", "expenses", { category: "toll", amount_cents: 1, status: "actual", supersedes_id: "nope" })).status, 422);
// a week-level fuel purchase stops estimated fuel counting (no double count) but stays visible
await r.api("POST", "expenses", { category: "fuel", amount_cents: 90000, status: "actual", description: "Pump", posting_date: "2026-12-08" });
sum = (await r.api("GET", "summary?kind=week&anchor=2026-12-09")).body;
assert.equal(sum.by_category.fuel, 90000);
const tx2 = (await r.api("GET", "transactions?kind=week&anchor=2026-12-09&category=fuel")).body;
assert.ok(tx2.items.some((e) => !e.counted && /replaced by fuel purchases/.test(e.why)));
// edit with a stale revision conflicts; concurrent edits: exactly one wins; void removes it
const pump = tx2.items.find((e) => e.description === "Pump");
const [p1, p2] = await Promise.all([
  r.api("PATCH", `expenses/${pump.id}`, { expected_revision: pump.revision, amount_cents: 91000 }),
  r.api("PATCH", `expenses/${pump.id}`, { expected_revision: pump.revision, amount_cents: 92000 }),
]);
assert.deepEqual([p1.status, p2.status].sort(), [200, 409]);
assert.equal((await r.api("PATCH", `expenses/${pump.id}`, { expected_revision: pump.revision, amount_cents: 5 })).body.error, "conflict");
const cur = (await r.api("GET", "transactions?kind=week&anchor=2026-12-09&q=pump")).body.items[0];
assert.equal((await r.api("POST", `expenses/${cur.id}/void`, { expected_revision: cur.revision })).status, 200);
sum = (await r.api("GET", "summary?kind=week&anchor=2026-12-09")).body;
assert.ok(sum.by_category.fuel > 40000); // estimates count again once the purchase is voided
assert.equal((await r.api("PATCH", `expenses/ent:rev:${a1.id}`, { expected_revision: 1, amount_cents: 1 })).status, 422); // revenue is Telegram-only
assert.ok((await r.api("GET", `loads/${a1.id}`)).body.history.some((h) => h.entity === "entry"));

// month view groups by posting date; csv and validation
const month = (await r.api("GET", "summary?kind=month&anchor=2026-12-20")).body;
assert.equal(month.period.start, "2026-12-01");
assert.equal(month.totals.revenue_cents, 240000);
const nov = (await r.api("GET", "summary?kind=month&anchor=2026-11-10")).body;
assert.equal(nov.totals.revenue_cents, 0);
await r.api("POST", "expenses", { category: "other_expense", amount_cents: 1234, description: "=HYPERLINK(\"x\")", posting_date: "2026-12-08" });
const csv = await r.api("GET", "export.csv?kind=month&anchor=2026-12-01");
assert.match(csv.headers.get("Content-Type"), /text\/csv/);
assert.match(csv.text, /^posting_date,week_start/);
assert.match(csv.text, /"'=HYPERLINK\(""x""\)"/);
assert.equal((await r.api("GET", "transactions?kind=week&limit=1000")).status, 400);
assert.equal((await r.api("GET", "transactions?from=2020-01-01&to=2026-12-01")).status, 400);
assert.equal((await r.api("GET", "transactions?kind=week&category=bogus")).status, 400);
assert.equal((await r.api("GET", "summary?kind=year")).status, 400);
assert.equal((await r.api("POST", "expenses", { category: "toll", amount_cents: 1.5 })).status, 400);
const page1 = (await r.api("GET", "transactions?kind=month&anchor=2026-12-01&limit=3")).body;
assert.equal(page1.items.length, 3); assert.ok(page1.next_cursor);

// closing the week keeps loads itemized, and the month total is unchanged
const netBefore = month.totals.net_cents;
await r.tg("/newweek");
const after = (await r.api("GET", "summary?kind=month&anchor=2026-12-01")).body;
assert.equal((await r.api("GET", "loads?kind=month&anchor=2026-12-01")).body.total, 2);
assert.ok(Math.abs(after.totals.revenue_cents - 240000) === 0);
// the only changes: the $12.34 manual expense added after `month` was read, and the NEW open week's own fixed costs ($2,010) + deposit ($250)
assert.equal(after.totals.net_cents, netBefore - 1234 - 201000 - 25000);

// ---- legacy summaries: shown separately, excluded from itemized totals ----
{
  const l = await rig();
  const plan = planImport(JSON.parse(readFileSync(new URL("../fixtures/state-closed-weeks.json", import.meta.url), "utf8")), { now: NOW });
  await l.db.batch(plan.sql.map((s) => l.db.prepare(s.sql).bind(...s.params)));
  const m = (await l.api("GET", "summary?kind=month&anchor=2026-11-10")).body;
  assert.equal(m.legacy.weeks.length, 3);
  assert.equal(m.totals.revenue_cents, 0);
  assert.equal(m.legacy.excluded_from_totals, true);
}
console.log("api tests passed");
{
  const g = await rig();
  await g.tg("/set mpg 8.5"); await g.tg(LOAD("G1", 100)); await g.tg("500");
  const rev = (await g.api("GET", "transactions?kind=week&group=revenue")).body.items;
  assert.deepEqual(rev.map((e) => e.category), ["freight_revenue"]);
  const dep = (await g.api("GET", "transactions?kind=week&group=deposits")).body.items;
  assert.deepEqual(dep.map((e) => e.category), ["deposit"]); // deposits are separate from operating expenses
  const exp = (await g.api("GET", "transactions?kind=week&group=expenses")).body.items;
  assert.ok(exp.length > 0 && exp.every((e) => e.category !== "deposit" && e.category !== "freight_revenue"));
  assert.equal((await g.api("GET", "transactions?kind=week&group=zzz")).status, 400);
}
console.log("group filter ok");
