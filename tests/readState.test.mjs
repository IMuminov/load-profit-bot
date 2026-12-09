import assert from "node:assert/strict";
import worker from "../src/worker.js";

const TOKEN = "t".repeat(40);
const state = { settings: { mpg: 8.5 }, week: { loads: [{ loadNo: "A1", rate: 2400, miles: 870 }] }, history: [] };
const STATE = { get: async () => state, put: async () => { throw new Error("must not write"); } };
const env = { STATE, FINANCE_READ_TOKEN: TOKEN };
const call = (init = {}, e = env) => worker.fetch(new Request("https://bot.example.workers.dev/finance-read/state", init), e);
const pages = "https://imuminov.github.io";

let r = await call({ headers: { Authorization: `Bearer ${TOKEN}`, Origin: pages } });
assert.equal(r.status, 200);
assert.equal(r.headers.get("Access-Control-Allow-Origin"), pages);
assert.equal(r.headers.get("Cache-Control"), "no-store");
assert.deepEqual((await r.json()).state, state);

assert.equal((await call({ headers: { Authorization: "Bearer wrong", Origin: pages } })).status, 401);
assert.equal((await call({ headers: { Origin: pages } })).status, 401);
assert.equal((await call({ headers: { Authorization: `Bearer ${TOKEN}` } }, { STATE, FINANCE_READ_TOKEN: "short" })).status, 503);
assert.equal((await call({ headers: { Authorization: `Bearer ${TOKEN}` } }, { STATE })).status, 503);
// other sites get no CORS permission, so a browser on them cannot read the response
r = await call({ headers: { Authorization: `Bearer ${TOKEN}`, Origin: "https://evil.example" } });
assert.equal(r.headers.get("Access-Control-Allow-Origin"), null);
assert.equal((await call({ method: "OPTIONS", headers: { Origin: "https://evil.example" } })).status, 403);
r = await call({ method: "OPTIONS", headers: { Origin: pages } });
assert.equal(r.status, 204);
assert.match(r.headers.get("Access-Control-Allow-Headers"), /Authorization/);
assert.equal((await call({ method: "POST", headers: { Authorization: `Bearer ${TOKEN}` } })).status, 405);
console.log("read-state tests passed");
