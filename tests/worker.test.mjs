import assert from "node:assert/strict";
import worker from "../src/worker.js";
import { createD1 } from "./d1.mjs";
import { LOAD } from "./helpers.mjs";

const sent = [];
globalThis.fetch = async (url, init) => {
  if (String(url).includes("/sendMessage")) sent.push(JSON.parse(init.body).text);
  return new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } });
};
const kv = new Map();
const STATE = { get: async (k) => (kv.has(k) ? JSON.parse(kv.get(k)) : null), put: async (k, v) => { kv.set(k, v); } };
const assets = [];
const ASSETS = { fetch: async (req) => { assets.push(new URL(req.url).hostname); return new Response("<html>app</html>"); } };
const base = { BOT_TOKEN: "t", WEBHOOK_SECRET: "s", ALLOWED_CHAT_ID: "7", STATE, ASSETS, FINANCE_HOST: "fin.test" };
let uid = 0;
const hook = (env, text, secret = "s", chat = 7) => worker.fetch(new Request("https://bot.workers.dev/webhook", {
  method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": secret, "Content-Type": "application/json" },
  body: JSON.stringify({ update_id: ++uid, message: { chat: { id: chat }, text } }),
}), env);

assert.equal((await hook(base, "/week", "wrong")).status, 403);
await hook(base, "/week", "s", 999); assert.equal(sent.length, 0); // other chats are ignored

// legacy writer still works unchanged
await hook(base, LOAD("K1")); assert.match(sent.at(-1), /Load K1/); assert.equal(JSON.parse(kv.get("state")).week.loads.length, 1);

// paused: nothing written anywhere
const db = createD1();
await hook({ ...base, WRITER: "paused", DB: db }, LOAD("K2"));
assert.match(sent.at(-1), /Nothing was saved/);
assert.equal(JSON.parse(kv.get("state")).week.loads.length, 1);

// d1 writer: saved in D1, KV untouched
const env = { ...base, WRITER: "d1", DB: db };
await hook(env, LOAD("K3")); assert.match(sent.at(-1), /Load K3/);
assert.equal((await db.prepare("SELECT COUNT(*) n FROM loads").first()).n, 1);
assert.equal(JSON.parse(kv.get("state")).week.loads.length, 1);

// D1 failure -> honest error, no success text
const broken = { ...env, DB: { ...db, batch: async () => { throw new Error("boom"); }, prepare: db.prepare } };
await hook(broken, LOAD("K4")); assert.match(sent.at(-1), /Could not save\. Nothing was changed/);

// the frontend is served only on the owner hostname; everything else is the inert "ok"
const get = (host) => worker.fetch(new Request(`https://${host}/`), env);
assert.equal(await (await get("fin.test")).text(), "<html>app</html>");
assert.equal(await (await get("bot.workers.dev")).text(), "ok");
assert.deepEqual(assets, ["fin.test"]);
assert.match(await (await worker.fetch(new Request("https://bot.workers.dev/status"), { ...env, BOT_TOKEN: "" })).text(), /WRITER: d1/);
console.log("worker tests passed");
