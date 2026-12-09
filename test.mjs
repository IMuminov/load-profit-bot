import assert from "node:assert/strict";
import { handle, newState } from "./src/bot.js";
import { calcWeek, DEFAULT_SETTINGS } from "./src/calc.js";
import { BTN, parseDate, mondayOf, handleCallback, normalize } from "./src/bot.js";
import { parseLoad } from "./src/parse.js";

const SAMPLE = `Broker: TRAFFIX

Load# T01770893
🚚
=========================
Pickup# FA2B3-5696

=========================

1️⃣PU:  12-06-2026 asap

📍80 COUNTY RD JERSEY CITY, NJ 07097


========================
2️⃣ DEL: 12-06-2026 18:30

📍2201 E COLLEGE AVE OAK CREEK, WI 53154


========================
⚠️ Potential Charges:
▸ $100 – Missing signature on BOL
=====================
❕DH: 0 miles ❕
❕Loaded: 870 miles ❕
❕Overall:  870miles❕`;

const p = parseLoad(SAMPLE);
assert.equal(p.loadNo, "T01770893");
assert.equal(p.broker, "TRAFFIX");
assert.equal(p.pu.zip, "07097");
assert.equal(p.del.zip, "53154");
assert.equal(p.miles, 870);
assert.equal(p.dh, 0);

const at = (s) => ({ now: new Date(s) });
const SUN = at("2026-12-06T15:00:00Z"), TUE = at("2026-12-08T15:00:00Z"), MON = at("2026-12-14T15:00:00Z");
const W1 = "2026-11-30", W2 = "2026-12-07";
const withLoad = (no, date) => SAMPLE.replace("T01770893", no).replace(/12-06-2026/g, date);

assert.equal(parseDate("12-06-2026 asap", new Date()), "2026-12-06");
assert.equal(parseDate("12/6/26 08:00", new Date()), "2026-12-06");
assert.equal(mondayOf("2026-12-06"), "2026-11-30");

// add a load, answer the rate
let r = await handle(SAMPLE, newState(), SUN);
assert.match(r.reply, /870 mi/);
assert.equal(r.state.pending, "rate");
assert.equal(r.cleanInput, false);                       // forwarded load stays
r = await handle(SAMPLE, r.state, SUN);
assert.match(r.reply, /Already counted/);                // duplicate ignored
r = await handle("2400", r.state, SUN);
assert.match(r.reply, /net -\$666\.42/);                // 2400-288-78.30-440.12-250-2010
assert.equal(r.keep, true);
assert.equal(r.state.weeks[W1].loads.length, 1);

// prorate + deposit
r = await handle("/days 3", r.state, SUN);
assert.ok(Math.abs(calcWeek(r.state.settings, r.state.weeks[W1]).fixed - 924.2857) < 0.01);
r = await handle("/deposit off", r.state, SUN);
assert.equal(r.state.weeks[W1].depositOn, false);

// a load dated last week, forwarded on Tuesday, goes to last week
r = await handle(withLoad("T2", "12-05-2026"), r.state, TUE);
assert.match(r.reply, /Goes to week Nov 30/);
r = await handle("1000", r.state, TUE);
assert.match(r.reply, /Filed under week Nov 30/);
assert.equal(r.state.weeks[W1].loads.length, 2);

// a load for this week
r = await handle(withLoad("T3", "12-08-2026"), r.state, TUE);
r = await handle("3000", r.state, TUE);
assert.equal(r.state.weeks[W2].loads.length, 1);
r = await handle(BTN.profit, r.state, TUE);
assert.match(r.reply, /This week \(Dec 7 – Dec 13\)/);
assert.equal(r.keep, false); assert.equal(r.cleanInput, true);

// deposit cap runs through weeks in order: W1 off, W2 charged 250
const s2 = structuredClone(r.state); s2.settings.paid = 2400;
const { calcWeek: cw } = await import("./src/calc.js");
r = await handle(BTN.profit, s2, TUE);
assert.match(r.reply, /Deposit  -\$100\.00/);
assert.match(r.reply, /NET PROFIT/);
assert.match(r.reply, /Per mile: gross/);
assert.doesNotMatch(r.reply, /T3/);           // only $100 left of the cap

// Monday: buttons show last week, one-time "Week closed" summary
r = await handle(BTN.profit, r.state, MON);
assert.equal(r.notices.length, 1);
assert.match(r.reply, /Last week \(Dec 7 – Dec 13\)/);
// several weeks with loads: Week asks which one; a tap shows that week's loads
r = await handle(BTN.week, r.state, MON);
assert.equal(r.notices.length, 0);
assert.equal(r.reply, "Which week?");
assert.deepEqual(r.inline.map((x) => x[0].callback_data), ["w:2026-12-07", "w:2026-11-30", "X"]);
assert.match(r.inline[0][0].text, /^Last week · 1 load/);
let cb = handleCallback("w:2026-12-07", r.state, MON);
assert.match(cb.reply, /Week \(Dec 7 – Dec 13\)/);
assert.match(cb.reply, /T3/);
assert.equal(handleCallback("W", r.state, MON).reply, "Which week?");
// months: Nov 30–Dec 6 week has loads dated Dec 5 and Dec 6, Dec 7 week a load on Dec 8
r = await handle(BTN.month, r.state, MON);
assert.match(r.reply, /December 2026/);                     // one month with loads: shown directly
assert.match(r.reply, /3 load\(s\)/);
// totals = sum of the weeks
r = await handle(BTN.totals, r.state, MON);
assert.match(r.reply, /^TOTALS \(Nov 30 – Dec 13\)/);
assert.match(r.reply, /GROSS \$6,400\.00/);

// clear this week + undo; cleared loads can be added again
r = await handle(withLoad("T4", "12-15-2026"), r.state, MON);
r = await handle("500", r.state, MON);
r = await handle("/clearweek", r.state, MON);
assert.match(r.reply, /Cleared 1 load/);
assert.equal(r.state.weeks["2026-12-14"].loads.length, 0);
r = await handle("/undo", r.state, MON);
assert.equal(r.state.weeks["2026-12-14"].loads.length, 1);
r = await handle("/clearweek last", r.state, MON);
assert.equal(r.state.weeks[W2].loads.length, 0);
r = await handle(withLoad("T3", "12-08-2026"), r.state, MON);
assert.doesNotMatch(r.reply, /Already counted/);

// /remove N, then re-forward adds again
r = await handle("/remove last 1", r.state, MON);
assert.equal(r.state.weeks[W2].loads.length, 0);

// no load number: matched on stops and times
const noNo = SAMPLE.replace(/Load# T01770893/, "").replace(/12-06-2026/g, "12-16-2026");
r = await handle(noNo, newState(), MON); r = await handle("900", r.state, MON);
r = await handle(noNo, r.state, MON);
assert.match(r.reply, /Already counted/);

// no miles in message -> zip fallback with deadhead from last drop
const noMiles = SAMPLE.replace(/❕DH[\s\S]*$/, "");
const calls = [];
const deps = { ...SUN, zipMiles: async (a, b) => { calls.push([a, b]); return 100; } };
let st = newState(); st.lastZip = "60601";
r = await handle(noMiles, st, deps);
assert.deepEqual(calls, [["60601", "07097"], ["07097", "53154"]]);
assert.match(r.reply, /200 mi/);
r = await handle(noMiles, newState(), SUN);
assert.equal(r.state.pending, "miles");
r = await handle("870", r.state, SUN);
assert.equal(r.state.pending, "rate");

// old saved format migrates
const old = { settings: {}, week: { start: W1, loads: [{ loadNo: "X1", miles: 10, rate: 20 }], days: 7, depositOn: true }, history: [] };
r = await handle(BTN.week, old, SUN);
assert.match(r.reply, /X1/);

// rate confirmation text
import { findRate, findLoadNo, contentText } from "./src/ratecon.js";
assert.equal(findRate("Freight\n$3,500.00 USD\nTotal\nUSD\n$3,500.00\nTotal Miles:\n876.6 Mi\nLate Pickup: $300 SOLO $500 TEAMS"), 3500);
assert.equal(findRate("Line Haul: $2,100.00\nFuel Surcharge $150.00\nTotal Carrier Pay: $2,250.00"), 2250);
assert.equal(findRate("Rate: $1,800"), 1800);
assert.equal(findRate("no money here"), null);
assert.equal(findLoadNo("Traffix Load #: T01770893\nDate"), "T01770893");
assert.equal(contentText("BT /F1 12 Tf (Total)Tj 1 0 0 1 9 9 Tm [(USD )-20($3,500.00)]TJ ET"), "Total\nUSD $3,500.00\n");
let rr = await handle("", newState(), { ...SUN, rateCon: { loadNo: "T01770893", rate: 3500 } });
assert.match(rr.reply, /saved from the PDF/);
rr = await handle(SAMPLE, rr.state, SUN);
assert.match(rr.reply, /\$3,500\.00/);
assert.equal(rr.state.pending, null);

// month split: a week spanning two months shares its weekly costs by days
{
  const { calcWeek: cwk } = await import("./src/calc.js");
  let q = await handle(withLoad("M1", "11-30-2026"), newState(), SUN); q = await handle("1000", q.state, SUN);
  q = await handle(withLoad("M2", "12-04-2026"), q.state, SUN); q = await handle("2000", q.state, SUN);
  const mm = await handle(BTN.month, q.state, SUN);
  assert.equal(mm.reply, "Which month?");
  const nov = handleCallback("m:2026-11", q.state, SUN).reply, dec = handleCallback("m:2026-12", q.state, SUN).reply;
  assert.match(nov, /November 2026\n1 load/); assert.match(dec, /GROSS \$2,000\.00/);
  const wk = cwk(q.state.settings, q.state.weeks["2026-11-30"]);
  const fx = (t) => parseFloat(t.match(/Fixed costs {2}-\$([\d,.]+)/)[1].replace(/,/g, ""));
  assert.ok(Math.abs(fx(nov) - wk.fixed / 7) < 0.01 && Math.abs(fx(dec) - wk.fixed * 6 / 7) < 0.01);
}

// Settings: all by buttons; a value can be typed after "✏️ Type"
{
  let q = await handle(BTN.settings, newState(), SUN);
  assert.match(q.reply, /SETTINGS/);
  const cbs = q.inline.map((x) => x[0].callback_data);
  assert.ok(cbs.includes("F") && cbs.includes("s:mpg") && cbs.includes("s:fuel"));
  let c = handleCallback("a:mpg:0.5", q.state, SUN);
  assert.equal(c.state.settings.mpg, 9);
  c = handleCallback("a:mpg:-0.1", c.state, SUN);
  assert.equal(c.state.settings.mpg, 8.9);
  c = handleCallback("t:fuel", c.state, SUN);
  assert.equal(c.state.pendingSet, "fuel");
  q = await handle("$3.89", c.state, SUN);
  assert.equal(q.state.settings.fuel, 3.89);
  assert.match(q.reply, /Saved/);
  assert.equal(q.state.pendingSet, null);
  c = handleCallback("t:share", q.state, SUN);
  q = await handle("abc", c.state, SUN);                 // not a number: asks again
  assert.equal(q.state.pendingSet, "share");
  q = await handle(BTN.profit, q.state, SUN);             // a button cancels the request
  assert.equal(q.state.pendingSet, null);
  c = handleCallback("t:mpg", q.state, SUN);
  q = await handle(SAMPLE, c.state, SUN);                 // a forwarded load is still a load
  assert.match(q.reply, /870 mi/);
  // fixed costs
  c = handleCallback("F", q.state, SUN);
  assert.match(c.reply, /FIXED COSTS/);
  c = handleCallback("fd:0:50", c.state, SUN);            // Insurance 350 -> 400
  assert.equal(c.state.settings.fixed[0][1], 400);
  c = handleCallback("fp:0", c.state, SUN);
  assert.equal(c.state.settings.fixed[0][2], 0);
  c = handleCallback("ft:1", c.state, SUN);
  q = await handle("45", c.state, SUN);
  assert.equal(q.state.settings.fixed[1][1], 45);
  c = handleCallback("fa", q.state, SUN);
  q = await handle("Parking 40", c.state, SUN);
  assert.deepEqual(q.state.settings.fixed.at(-1), ["Parking", 40, 0]);
  const n = q.state.settings.fixed.length;
  c = handleCallback("fr:" + (n - 1), q.state, SUN);
  assert.match(c.reply, /Remove Parking/);
  assert.equal(c.state.settings.fixed.length, n);
  c = handleCallback("fR:" + (n - 1), c.state, SUN);
  assert.equal(c.state.settings.fixed.length, n - 1);
  c = handleCallback("wb", c.state, SUN);
  assert.equal(c.state.settings.weekby, "delivery");
  c = handleCallback("t:home", c.state, SUN);
  q = await handle("60601", c.state, SUN);
  assert.equal(q.state.settings.home, "60601");
  // week/month buttons unaffected
  assert.equal(handleCallback("m:2026-12", q.state, SUN).reply.split("\n")[0], "December 2026");
}

// Back / Close: a fresh plain message (brings the bottom keyboard back)
{
  const q = await handle(BTN.settings, newState(), SUN);
  assert.equal(q.inline.at(-1)[0].callback_data, "X");
  const x = handleCallback("X", q.state, SUN);
  assert.equal(x.fresh, true);
  assert.match(x.reply, /NET PROFIT/);
  assert.equal(x.inline, undefined);
}
// a date with no year means the nearest one
assert.equal(parseDate("01-02", new Date("2026-12-31T12:00:00Z")), "2027-01-02");
assert.equal(parseDate("12-30", new Date("2027-01-02T12:00:00Z")), "2026-12-30");
assert.equal(parseDate("06-15", new Date("2026-06-10T12:00:00Z")), "2026-06-15");

// Data from the original load-profit-bot (one open week, closed-week totals): nothing is lost.
{
  const old = {
    settings: { mpg: 8.5, paid: 500, fixed: [] },
    week: { days: 5, depositOn: false, loads: [
      { loadNo: "A1", miles: 800, rate: 2000, from: "07097", to: "19103", pu: "12-02-2026 asap", del: "12-03-2026 08:00" },
      { loadNo: "A2", miles: 300, rate: null, from: "19103", to: "21201", pu: "no date", del: "" },
    ] },
    history: [{ date: "2026-11-29", loads: 3, miles: 1500, gross: 4000, net: 1200 }],
    pending: "rate",
  };
  const s = normalize(structuredClone(old));
  assert.equal(s.week, undefined);
  assert.deepEqual(s.history, old.history);
  // A1 by its pickup date (week of Mon Nov 30); A2 has none: the week after the last closed one (also Nov 30)
  assert.deepEqual(Object.keys(s.weeks), ["2026-11-30"]);
  assert.deepEqual(s.weeks["2026-11-30"].loads.map((l) => l.loadNo), ["A1", "A2"]);
  assert.deepEqual([s.weeks["2026-11-30"].days, s.weeks["2026-11-30"].depositOn], [5, false]);
  // the rate the old bot was waiting for goes to A2
  const r = await handle("1500", s, at("2026-12-02T15:00:00Z"));
  assert.equal(r.state.weeks["2026-11-30"].loads[1].rate, 1500);
  // the same load forwarded again is a repeat
  assert.match((await handle(SAMPLE.replace("T01770893", "A1"), r.state, at("2026-12-02T15:00:00Z"))).reply, /Already counted/);
}

// /history: calendar weeks and old closed-week totals, newest first, 10 per page; no week is dropped
{
  let st = newState();
  st.history = [{ date: "2025-01-05", loads: 1, miles: 100, gross: 500, net: 100 }];
  for (let i = 0; i < 70; i++) {
    const start = mondayOf(new Date(Date.UTC(2025, 1, 3) + i * 7 * 864e5).toISOString().slice(0, 10));
    st.weeks[start] = { start, days: 7, depositOn: true, loads: [{ key: "N:W" + i, loadNo: "W" + i, miles: 100, rate: 300, date: start }] };
  }
  st = (await handle(SAMPLE, st, at("2026-12-07T15:00:00Z"))).state; // adding a load used to cut to 60 weeks
  assert.equal(Object.keys(st.weeks).length, 71);
  const p1 = (await handle("/history", st, SUN)).reply;
  assert.match(p1, /^Week history · page 1\/8\n/);
  assert.match(p1.split("\n")[1], /^Nov 30 – Dec 6: 1 loads/);
  const p8 = (await handle("/history 8", st, SUN)).reply;
  assert.match(p8.split("\n").at(-1), /^2025-01-05: 1 loads, 100 mi, gross \$500\.00, net \$100\.00$/);
  assert.match((await handle("/history 9", st, SUN)).reply, /page from 1 to 8/);
}

console.log("all tests passed");
