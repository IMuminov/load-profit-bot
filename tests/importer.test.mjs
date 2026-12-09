import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createD1 } from "./d1.mjs";
import { planImport, assertSafeToImport, renderSql } from "../src/ledger/importer.js";

const fx = (n) => JSON.parse(readFileSync(new URL(`../fixtures/${n}.json`, import.meta.url), "utf8"));
const baseline = fx("baseline");
const NOW = Date.parse("2026-12-09T15:00:00Z");

async function importInto(db, state) {
  await assertSafeToImport(db);
  const plan = planImport(state, { now: NOW, sourceHash: "t" });
  await db.batch(plan.sql.map((s) => db.prepare(s.sql).bind(...s.params)));
  return plan;
}
const count = async (db, t) => (await db.prepare(`SELECT COUNT(*) n FROM ${t}`).first()).n;

// open week: loads, settings, reconciliation to baseline
{
  const db = createD1();
  const plan = await importInto(db, fx("state-open-week"));
  assert.equal(await count(db, "loads"), 2);
  assert.equal(await count(db, "ledger_entries"), 2);
  assert.equal(plan.reconciliation.open_week.legacy_gross_cents, Math.round(baseline["open-week"].gross * 100));
  assert.ok(Math.abs(plan.reconciliation.open_week.net_diff_cents) <= plan.reconciliation.tolerance_cents);
  assert.equal(Math.abs(plan.reconciliation.open_week.legacy_net_cents - Math.round(baseline["open-week"].net * 100)) <= 1, true);
  const paid = await db.prepare("SELECT value FROM settings WHERE key='paid'").first();
  assert.equal(JSON.parse(paid.value), 500);
  assert.equal((await db.prepare("SELECT start_date FROM weeks WHERE id='wk:kv-open'").first()).start_date, "2026-12-06");
}

// pending rate: stays "rate pending", no revenue invented, pending context pinned to the load id
{
  const db = createD1();
  const plan = await importInto(db, fx("state-pending-rate"));
  const l = await db.prepare("SELECT status, rate_cents FROM loads").first();
  assert.deepEqual({ ...l }, { status: "rate_pending", rate_cents: null });
  assert.equal(await count(db, "ledger_entries"), 0);
  const b = await db.prepare("SELECT pending_kind, pending_load_id FROM bot_state").first();
  assert.deepEqual({ ...b }, { pending_kind: "rate", pending_load_id: "ld:kv:001" });
  assert.equal(plan.counts.rate_pending_loads, 1);
}

// closed weeks: summaries only, never loads or expenses; totals reconcile to the baseline
{
  const db = createD1();
  const plan = await importInto(db, fx("state-closed-weeks"));
  assert.equal(await count(db, "weeks WHERE kind='legacy_summary'"), 3);
  assert.equal(await count(db, "loads"), 0);
  assert.equal(await count(db, "ledger_entries"), 0);
  const c = plan.reconciliation.closed_weeks;
  assert.equal(c.legacy_gross_cents, baseline["closed-weeks"].gross * 100);
  assert.equal(c.legacy_net_cents, Math.round(baseline["closed-weeks"].net * 100));
  const w = await db.prepare("SELECT status, start_date, end_date FROM weeks WHERE id='wk:legacy:0001'").first();
  assert.deepEqual({ ...w }, { status: "closed", start_date: null, end_date: "2026-11-15" });
  // legacy weeks plus the open week that follows the last close
  assert.equal((await db.prepare("SELECT start_date FROM weeks WHERE status='open'").first()).start_date, "2026-11-30");
}

// repeatable: running again changes nothing; refuses after live writes
{
  const db = createD1();
  await importInto(db, fx("state-open-week"));
  await importInto(db, fx("state-open-week"));
  assert.equal(await count(db, "loads"), 2);
  assert.equal(await count(db, "weeks"), 1);
  await db.prepare("INSERT INTO processed_updates (update_id, created_at) VALUES (1, 'x')").run();
  await assert.rejects(() => assertSafeToImport(db), /live writes/);
}

// sql script rendering quotes values
assert.match(renderSql([{ sql: "INSERT INTO t VALUES (?, ?, ?)", params: ["O'Neil", 3, null] }]), /'O''Neil', 3, NULL/);
console.log("importer tests passed");
