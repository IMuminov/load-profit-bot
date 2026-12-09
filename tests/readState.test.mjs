import assert from "node:assert/strict";
import worker from "../src/worker.js";
import { weekStart, addDays } from "../src/bot.js";

const TOKEN = "t".repeat(40);
const state = { settings: { mpg: 8.5 }, week: { loads: [{ loadNo: "A1", rate: 2400, miles: 870 }] }, history: [] };
let stored = state;
const STATE = { get: async (k) => (k === "state" ? stored : null), put: async () => { throw new Error("must not write"); } };
const env = { STATE, FINANCE_READ_TOKEN: TOKEN };
const call = (init = {}, e = env) => worker.fetch(new Request("https://bot.example.workers.dev/finance-read/state", init), e);
const pages = "https://imuminov.github.io";

let r = await call({ headers: { Authorization: `Bearer ${TOKEN}`, Origin: pages } });
assert.equal(r.status, 200);
assert.equal(r.headers.get("Access-Control-Allow-Origin"), pages);
assert.equal(r.headers.get("Cache-Control"), "no-store");
// the original one-open-week format still reads the same
let got = (await r.json()).state;
assert.deepEqual(got.week.loads.map((l) => [l.loadNo, l.rate, l.miles]), [["A1", 2400, 870]]);
assert.deepEqual(got.history, []);
assert.equal(got.settings.mpg, 8.5);

// calendar weeks are sent in the same shape: earlier weeks as closed totals, this week as the open week
const cur = weekStart(new Date(), "America/New_York"), prev = addDays(cur, -7);
const load = (loadNo, rate, miles) => ({ key: "N:" + loadNo, loadNo, rate, miles, from: "07097", to: "19103", pu: null, del: null, date: null });
stored = {
  settings: { mpg: 8.5, fixed: [] },
  weeks: { [prev]: { start: prev, days: 7, depositOn: false, loads: [load("P1", 1000, 500)] }, [cur]: { start: cur, days: 5, depositOn: true, loads: [load("C1", 2000, 900)] } },
  history: [{ date: "2026-11-01", loads: 2, miles: 1200, gross: 3000, net: 900 }],
};
got = (await (await call({ headers: { Authorization: `Bearer ${TOKEN}` } })).json()).state;
assert.deepEqual(got.history.map((h) => [h.date, h.loads, h.gross]), [["2026-11-01", 2, 3000], [addDays(prev, 6), 1, 1000]]);
assert.equal(got.history[1].net, 1000 - 120 - 45 - (500 / 8.5) * 4.3); // share 12%, truck $0.09/mi, fuel; no fixed, no deposit
assert.deepEqual(got.week.loads.map((l) => l.loadNo), ["C1"]);
assert.deepEqual([got.week.days, got.week.depositOn], [5, true]);
stored = state;

assert.equal((await call({ headers: { Authorization: "Bearer wrong", Origin: pages } })).status, 401);
assert.equal((await call({ headers: { Origin: pages } })).status, 401);
assert.equal((await call({ headers: { Authorization: `Bearer ${TOKEN}` } }, { STATE, FINANCE_READ_TOKEN: "short" })).status, 503);
assert.match((await (await call({ headers: { Authorization: `Bearer ${TOKEN}` } }, { STATE, FINANCE_READ_TOKEN: "short" })).json()).message, /Send \/website/);
assert.match((await (await call({ headers: { Authorization: `Bearer ${TOKEN}` } }, { STATE })).json()).message, /no read token yet.*\/website/);
assert.equal((await call({ headers: { Authorization: `Bearer ${TOKEN}` } }, { STATE })).status, 503);
// other sites get no CORS permission, so a browser on them cannot read the response
r = await call({ headers: { Authorization: `Bearer ${TOKEN}`, Origin: "https://evil.example" } });
assert.equal(r.headers.get("Access-Control-Allow-Origin"), null);
assert.equal((await call({ method: "OPTIONS", headers: { Origin: "https://evil.example" } })).status, 403);
r = await call({ method: "OPTIONS", headers: { Origin: pages } });
assert.equal(r.status, 204);
assert.match(r.headers.get("Access-Control-Allow-Headers"), /Authorization/);
assert.equal((await call({ method: "POST", headers: { Authorization: `Bearer ${TOKEN}` } })).status, 405);
// a token saved with a trailing line break still works
assert.equal((await call({ headers: { Authorization: `Bearer ${TOKEN}` } }, { STATE, FINANCE_READ_TOKEN: TOKEN + "\n" })).status, 200);
// a near-miss name is pointed out (name only)
const near = await call({ headers: { Authorization: `Bearer ${TOKEN}` } }, { STATE, "Finance_Read_Token": TOKEN });
assert.equal(near.status, 503);
assert.match((await near.json()).message, /"Finance_Read_Token".*exactly FINANCE_READ_TOKEN/);
// the token the bot made on /website (in its own storage) works with no dashboard secret; the secret still works too
const LINK = "a".repeat(48);
const withLink = { get: async (k) => (k === "state" ? state : k === "finance_link_token" ? LINK : null), put: async () => { throw new Error("must not write"); } };
assert.equal((await call({ headers: { Authorization: `Bearer ${LINK}`, Origin: pages } }, { STATE: withLink })).status, 200);
assert.equal((await call({ headers: { Authorization: `Bearer ${TOKEN}` } }, { STATE: withLink, FINANCE_READ_TOKEN: TOKEN })).status, 200);
assert.equal((await call({ headers: { Authorization: `Bearer ${"b".repeat(48)}` } }, { STATE: withLink })).status, 401);
console.log("read-state tests passed");
