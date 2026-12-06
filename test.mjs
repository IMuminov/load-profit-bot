import assert from "node:assert/strict";
import { handle, newState } from "./src/bot.js";
import { calcWeek, DEFAULT_SETTINGS } from "./src/calc.js";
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

let st = newState();
let r = await handle(SAMPLE, st);
assert.match(r.reply, /870 mi/);
assert.match(r.reply, /rate/i);
assert.equal(r.state.pending, "rate");

r = await handle(SAMPLE, r.state);
assert.match(r.reply, /already in this week/);

r = await handle("2400", r.state);
assert.match(r.reply, /NET -\$666\.42/); // 2400-288-78.30-440.12-250-2010
assert.equal(r.state.pending, null);

r = await handle("/days 3", r.state);
const c = calcWeek(r.state.settings, r.state.week);
assert.ok(Math.abs(c.fixed - 924.2857) < 0.01);

r = await handle("/deposit off", r.state);
assert.equal(calcWeek(r.state.settings, r.state.week).deposit, 0);

// deposit cap: only what is left is charged
const s2 = structuredClone(DEFAULT_SETTINGS); s2.paid = 2400;
assert.equal(calcWeek(s2, { loads: [], days: 7, depositOn: true }).deposit, 100);

r = await handle("/newweek", r.state);
assert.equal(r.state.settings.paid, 0); // deposit was off that week
assert.equal(r.state.week.loads.length, 0);

// no miles in message -> zip fallback with deadhead from last drop
const noMiles = SAMPLE.replace(/❕DH[\s\S]*$/, "");
const calls = [];
const deps = { zipMiles: async (a, b) => { calls.push([a, b]); return 100; } };
st = newState(); st.lastZip = "60601";
r = await handle(noMiles, st, deps);
assert.deepEqual(calls, [["60601", "07097"], ["07097", "53154"]]);
assert.match(r.reply, /200 mi/);

// no miles and no routing -> asks for miles, then rate
r = await handle(noMiles, newState());
assert.equal(r.state.pending, "miles");
r = await handle("870", r.state);
assert.equal(r.state.pending, "rate");

console.log("all tests passed");
