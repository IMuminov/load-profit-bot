// Regenerates fixtures/baseline.json from the fixtures using the CURRENT calcWeek (the legacy reference).
import { readFileSync, writeFileSync } from "node:fs";
import { calcWeek } from "../src/calc.js";
const out = {};
for (const n of ["open-week", "pending-rate"]) {
  const s = JSON.parse(readFileSync(`fixtures/state-${n}.json`, "utf8"));
  const c = calcWeek(s.settings, s.week);
  out[n] = Object.fromEntries(Object.entries(c).map(([k, v]) => [k, typeof v === "number" ? Math.round(v * 1e6) / 1e6 : v]));
}
const h = JSON.parse(readFileSync("fixtures/state-closed-weeks.json", "utf8")).history;
out["closed-weeks"] = { weeks: h.length, loads: h.reduce((a, x) => a + x.loads, 0), miles: h.reduce((a, x) => a + x.miles, 0),
  gross: h.reduce((a, x) => a + x.gross, 0), net: Math.round(h.reduce((a, x) => a + x.net, 0) * 100) / 100 };
writeFileSync("fixtures/baseline.json", JSON.stringify(out, null, 2) + "\n");
console.log(JSON.stringify(out, null, 2));
