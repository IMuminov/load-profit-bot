import assert from "node:assert/strict";
import worker from "../src/worker.js";
import { createD1 } from "./d1.mjs";
import { LOAD } from "./helpers.mjs";

const sent = [], markups = [];
let mid = 100;
globalThis.fetch = async (url, init) => {
  if (String(url).includes("/sendMessage")) { sent.push(JSON.parse(init.body).text); markups.push(JSON.parse(init.body).reply_markup); }
  return new Response(JSON.stringify({ ok: true, result: { message_id: ++mid } }), { headers: { "Content-Type": "application/json" } });
};
const kv = new Map();
const STATE = {
  get: async (k, type) => (kv.has(k) ? (type === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null),
  put: async (k, v) => { kv.set(k, v); }, delete: async (k) => { kv.delete(k); },
};
// loads stored by the bot (calendar weeks)
const kvLoads = () => Object.values(JSON.parse(kv.get("state")).weeks).flatMap((w) => w.loads).length;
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

// /website: the bot makes a read token in its own storage and replies with a link that carries it after "#"
await hook({ ...base, PUBLIC_URL: "https://weekly-net.example.workers.dev/" }, "/website");
const linkTok = kv.get("finance_link_token");
assert.match(linkTok, /^[0-9a-f]{48}$/);
assert.match(sent.at(-1), new RegExp(linkTok));
assert.equal(markups.at(-1).inline_keyboard[0][0].url,
  `https://imuminov.github.io/Elevation-profile/#bot=${encodeURIComponent("https://weekly-net.example.workers.dev")}&token=${linkTok}`);
const rd = await worker.fetch(new Request("https://bot.workers.dev/finance-read/state", { headers: { Authorization: `Bearer ${linkTok}` } }), base);
assert.equal(rd.status, 200);
await hook({ ...base, PUBLIC_URL: "https://weekly-net.example.workers.dev" }, "/website");
assert.notEqual(kv.get("finance_link_token"), linkTok); // a new link replaces the old token
const before = [kv.get("finance_link_token"), sent.length];
await hook({ ...base, PUBLIC_URL: "https://weekly-net.example.workers.dev" }, "/website", "s", 999); // a stranger gets no link
assert.deepEqual([kv.get("finance_link_token"), sent.length], before);

// KV writer (the bot)
await hook(base, LOAD("K1")); assert.match(sent.at(-1), /Load K1/); assert.equal(kvLoads(), 1);

// paused: nothing written anywhere
const db = createD1();
await hook({ ...base, WRITER: "paused", DB: db }, LOAD("K2"));
assert.match(sent.at(-1), /Nothing was saved/);
assert.equal(kvLoads(), 1);

// d1 writer: saved in D1, KV untouched
const env = { ...base, WRITER: "d1", DB: db };
await hook(env, LOAD("K3")); assert.match(sent.at(-1), /Load K3/);
assert.equal((await db.prepare("SELECT COUNT(*) n FROM loads").first()).n, 1);
assert.equal(kvLoads(), 1);

// D1 failure -> honest error, no success text
const broken = { ...env, DB: { ...db, batch: async () => { throw new Error("boom"); }, prepare: db.prepare } };
await hook(broken, LOAD("K4")); assert.match(sent.at(-1), /Could not save\. Nothing was changed/);

// the frontend is served only on the owner hostname; everything else is the inert "ok"
const get = (host) => worker.fetch(new Request(`https://${host}/`), env);
assert.equal(await (await get("fin.test")).text(), "<html>app</html>");
assert.equal(await (await get("bot.workers.dev")).text(), "ok");
assert.deepEqual(assets, ["fin.test"]);
assert.match(await (await worker.fetch(new Request("https://bot.workers.dev/status"), { ...env, BOT_TOKEN: "" })).text(), /WRITER: d1/);
assert.match(await (await worker.fetch(new Request("https://bot.workers.dev/status"), { ...env, BOT_TOKEN: "" })).text(), /^Worker is running\.\nVersion: /);
{
  const st = await (await worker.fetch(new Request("https://bot.workers.dev/status"), { ...base, BOT_TOKEN: "", FINANCE_READ_TOKEN: "x".repeat(48) + " " })).text();
  assert.match(st, /FINANCE_READ_TOKEN: set \(48 characters\)/);
  assert.match(st, /Settings this Worker sees: .*FINANCE_HOST.*FINANCE_READ_TOKEN/);
  assert.doesNotMatch(st, /xxxx/); // never a value
}
console.log("worker tests passed");
