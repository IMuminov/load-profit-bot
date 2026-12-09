import assert from "node:assert/strict";
import { createD1 } from "./d1.mjs";
import { processUpdate, ConflictError } from "../src/ledger/telegram.js";
import { handle, newState } from "../src/ledger/legacy-bot.js";

const LOAD = (no, miles = 870) => `Broker: TRAFFIX

Load# ${no}
=========================
1️⃣PU:  12-06-2026 asap

📍80 COUNTY RD JERSEY CITY, NJ 07097

========================
2️⃣ DEL: 12-06-2026 18:30

📍2201 E COLLEGE AVE OAK CREEK, WI 53154

========================
❕DH: 0 miles ❕
❕Loaded: ${miles} miles ❕
❕Overall:  ${miles}miles❕`;

const NOW = Date.parse("2026-12-09T15:00:00Z");
function rig() {
  const db = createD1();
  const sent = [];
  let id = 100;
  const run = (text, o = {}) => {
    const update = { update_id: o.id ?? ++id, message: { chat: { id: 7 }, text, reply_to_message: o.replyTo ? { text: o.replyTo } : undefined } };
    return processUpdate(db, update, { send: o.send || (async (t) => { sent.push(t); }), now: NOW });
  };
  return { db, sent, run };
}
const n = async (db, sql) => (await db.prepare(sql).first()).n;

// 1. forward -> Rate pending; rate reply updates the same load; no duplicate revenue
{
  const { db, sent, run } = rig();
  await run("/set mpg 8.5");
  await run(LOAD("T1"));
  assert.match(sent.at(-1), /What is the rate/);
  assert.equal((await db.prepare("SELECT status, rate_cents FROM loads").first()).status, "rate_pending");
  await run("/week"); assert.match(sent.at(-1), /Rate pending/); assert.match(sent.at(-1), /1 rate pending/);
  await run("2400");
  assert.match(sent.at(-1), /Net after deductions -\$666\.42/); // identical to the legacy bot's NET for this load
  assert.equal(await n(db, "SELECT COUNT(*) n FROM ledger_entries WHERE category='freight_revenue'"), 1);
  await run("/rate 2500");  // edit: the same revenue entry changes, history is kept
  assert.equal(await n(db, "SELECT COUNT(*) n FROM ledger_entries WHERE category='freight_revenue'"), 1);
  assert.equal(await n(db, "SELECT amount_cents n FROM ledger_entries WHERE category='freight_revenue'"), 250000);
  assert.ok(await n(db, "SELECT COUNT(*) n FROM revisions WHERE entity='load' AND action='set_rate'") >= 2);
}

// 2. duplicate delivery of the same Telegram update never duplicates; an unsent reply is replayed
{
  const { db, sent, run } = rig();
  await run(LOAD("T1"), { id: 500 });
  await run(LOAD("T1"), { id: 500 });
  assert.equal(await n(db, "SELECT COUNT(*) n FROM loads"), 1);
  await run("2400", { id: 501 }); await run("2400", { id: 501 }); await run("2400", { id: 501 });
  assert.equal(await n(db, "SELECT COUNT(*) n FROM ledger_entries WHERE category='freight_revenue'"), 1);
  // Telegram send fails after commit: retry of the same update re-sends the stored reply, still one load
  const r2 = rig();
  await assert.rejects(r2.run(LOAD("T9"), { id: 900, send: async () => { throw new Error("telegram down"); } }), /telegram down/);
  assert.equal(await n(r2.db, "SELECT COUNT(*) n FROM loads"), 1);
  await r2.run(LOAD("T9"), { id: 900 });
  assert.equal(await n(r2.db, "SELECT COUNT(*) n FROM loads"), 1);
  assert.match(r2.sent.at(-1), /Load T9/);
}

// 3. a rate reply goes to the ORIGINAL load even after another load was forwarded
{
  const { db, sent, run } = rig();
  await run(LOAD("A1")); const firstMsg = sent.at(-1);
  await run(LOAD("B2", 500));
  await run("1800", { replyTo: firstMsg });
  const rows = (await db.prepare("SELECT load_ref, rate_cents FROM loads ORDER BY seq").all()).results.map((r) => ({ ...r }));
  assert.deepEqual(rows, [{ load_ref: "A1", rate_cents: 180000 }, { load_ref: "B2", rate_cents: null }]);
  assert.match(sent.at(-1), /Load B2/); // it then asks about the load still missing a rate
}

// 4. failed save never produces a success message
{
  const { db, sent, run } = rig();
  await run("/help");
  const real = db.batch.bind(db);
  db.batch = async () => { throw new Error("D1 unavailable"); };
  const before = sent.length;
  await assert.rejects(run(LOAD("T1")), /D1 unavailable/);
  assert.equal(sent.length, before);
  db.batch = real;
  assert.equal(await n(db, "SELECT COUNT(*) n FROM loads"), 0);
}

// 5. concurrent updates: both land exactly once (loser re-plans); persistent conflicts report failure, never success
{
  const { db, sent, run } = rig();
  await run("/help");
  await Promise.all([run(LOAD("C1"), { id: 801 }), run(LOAD("C2"), { id: 802 }), run(LOAD("C3"), { id: 803 })]);
  assert.equal(await n(db, "SELECT COUNT(*) n FROM loads"), 3);
  assert.equal(await n(db, "SELECT COUNT(DISTINCT seq) n FROM loads"), 3);
  const rig2 = rig(); await rig2.run("/help");
  const real = rig2.db.batch.bind(rig2.db);
  rig2.db.batch = async (s) => { rig2.db.raw.exec("UPDATE bot_state SET revision = revision + 1"); return real(s); };
  const before = rig2.sent.length;
  await assert.rejects(rig2.run(LOAD("D1")), ConflictError);
  assert.equal(rig2.sent.length, before);
  assert.equal(await n(rig2.db, "SELECT COUNT(*) n FROM loads"), 0);
  void sent;
}

// 6. parity with the legacy bot, close the week, history, then a fresh week
{
  const { db, sent, run } = rig();
  let st = newState();
  for (const m of ["/set mpg 8.5", LOAD("P1"), "2400", LOAD("P2", 300), "900", "/days 4", "/deposit off"]) {
    st = (await handle(m, st)).state;
    await run(m);
  }
  const legacyNet = (await handle("/week", st)).reply.match(/NET (-?\$[\d,.]+)/)[1];
  await run("/week");
  assert.equal(sent.at(-1).match(/Net after deductions (-?\$[\d,.]+)/)[1], legacyNet);
  await run("/newweek");
  assert.match(sent.at(-1), /Week closed/);
  assert.equal(await n(db, "SELECT COUNT(*) n FROM weeks WHERE status='open'"), 1);
  assert.ok(await n(db, "SELECT COUNT(*) n FROM ledger_entries WHERE source LIKE 'system:%' OR source='fallback_mpg'") >= 4);
  assert.equal(await n(db, "SELECT COUNT(*) n FROM loads"), 2); // itemized loads survive the close
  await run("/history"); assert.match(sent.at(-1), /2 loads/);
  await run("/week"); assert.match(sent.at(-1), /Loads 0/);
  await run(LOAD("P1")); assert.match(sent.at(-1), /Load P1/); // the same ref may be reused in a new week
}
console.log("telegram tests passed");
