import { handle, normalize } from "./bot.js";
import { zipMiles } from "./ors.js";
import { handleFinance, isFinanceHost } from "./finance/api.js";
import { processUpdate, ConflictError } from "./ledger/telegram.js";
import { readState, READ_PATH } from "./finance/readState.js";

async function tg(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  return r.json().catch(() => ({ ok: false, description: "HTTP " + r.status }));
}
const send = (env, chatId, text) => tg(env, "sendMessage", { chat_id: chatId, text, disable_web_page_preview: true });

// GET /status: what is set up and what Telegram last reported. Shows no secret values.
async function status(env, origin) {
  const L = ["Worker is running."];
  L.push("BOT_TOKEN: " + (env.BOT_TOKEN ? "set" : "MISSING"));
  L.push("WEBHOOK_SECRET: " + (env.WEBHOOK_SECRET ? "set" : "MISSING"));
  L.push("ALLOWED_CHAT_ID: " + (env.ALLOWED_CHAT_ID ? "set (private)" : "not set yet (bot answers anyone with their chat id)"));
  L.push("WRITER: " + writerOf(env) + (env.DB ? " (D1 bound)" : " (no D1)"));
  L.push("FINANCE_READ_TOKEN: " + (env.FINANCE_READ_TOKEN ? (env.FINANCE_READ_TOKEN.length >= 32 ? "set" : "TOO SHORT (need 32+ characters)") : "not set (Finance page cannot read)"));
  L.push("STATE storage: " + (env.STATE && typeof env.STATE.get === "function" ? "connected" : "MISSING (add a KV binding named STATE)"));
  if (env.BOT_TOKEN) {
    const me = await tg(env, "getMe");
    L.push("Bot token valid: " + (me.ok ? "yes (@" + me.result.username + ")" : "NO - " + me.description));
    if (me.ok) {
      const w = await tg(env, "getWebhookInfo");
      const i = w.result || {};
      const expected = origin + "/webhook";
      L.push("Webhook address: " + (i.url ? (i.url === expected ? "correct" : "WRONG: " + i.url + " (should be " + expected + ")") : "NOT SET"));
      L.push("Waiting messages: " + (i.pending_update_count ?? "?"));
      if (i.last_error_message) {
        L.push("Last Telegram error: " + i.last_error_message + (i.last_error_date ? " (" + new Date(i.last_error_date * 1000).toISOString() + ")" : ""));
        if (/403/.test(i.last_error_message)) L.push("-> 403 means WEBHOOK_SECRET in Cloudflare differs from the one used to connect. Re-enter it, deploy, connect again.");
      } else L.push("Last Telegram error: none");
    }
  }
  return new Response(L.join("\n"), { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

// WRITER selects the single primary writer: "kv" (legacy, default), "d1", or "paused" (cutover window: nothing is written).
const writerOf = (env) => (env.WRITER === "d1" || env.WRITER === "paused" ? env.WRITER : "kv");

async function viaD1(env, update, msg) {
  const deps = { send: async (text) => {
    const r = await send(env, msg.chat.id, text);
    if (!r.ok) throw new Error("telegram send failed: " + (r.description || "?"));
  }, zipMiles: env.ORS_KEY ? (a, b) => zipMiles(env.ORS_KEY, a, b) : null };
  try {
    await processUpdate(env.DB, update, deps);
    return new Response("ok");
  } catch (e) {
    if (e instanceof ConflictError) await send(env, msg.chat.id, "Busy right now. Nothing was saved. Please send that again.");
    else if (/telegram send failed/.test(String(e && e.message))) return new Response("retry", { status: 500 }); // saved; Telegram redelivers and the stored reply is re-sent
    else await send(env, msg.chat.id, "Could not save. Nothing was changed. Please send that again.");
    return new Response("ok");
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === READ_PATH) return readState(req, env);
    const fin = await handleFinance(req, env);
    if (fin) return fin;
    // the Finance frontend is served only on the owner hostname (which Cloudflare Access protects)
    if (req.method === "GET" && isFinanceHost(req, env) && env.ASSETS) {
      return env.ASSETS.fetch(req);
    }
    if (req.method === "GET" && url.pathname === "/status") return status(env, url.origin);
    if (req.method !== "POST" || url.pathname !== "/webhook") return new Response("ok");
    if (req.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET) return new Response("no", { status: 403 });

    const update = await req.json();
    const msg = update.message;
    if (!msg || typeof msg.text !== "string") return new Response("ok");

    // Only the owner may use the bot. Until ALLOWED_CHAT_ID is set, tell the sender their id.
    if (!env.ALLOWED_CHAT_ID) {
      await send(env, msg.chat.id, `Your chat id is ${msg.chat.id}. Save it as the ALLOWED_CHAT_ID secret in Cloudflare, then deploy.`);
      return new Response("ok");
    }
    if (String(msg.chat.id) !== String(env.ALLOWED_CHAT_ID)) return new Response("ok");

    const writer = writerOf(env);
    if (writer === "paused") {
      await send(env, msg.chat.id, "Maintenance for a few minutes. Nothing was saved. Please send that again shortly.");
      return new Response("ok");
    }
    if (writer === "d1") {
      if (!env.DB || !Number.isInteger(update.update_id)) return new Response("ok");
      return viaD1(env, update, msg);
    }

    try {
      if (!env.STATE || typeof env.STATE.get !== "function") throw new Error("storage STATE is not connected. In Cloudflare add a KV binding named STATE, then deploy.");
      const raw = await env.STATE.get("state", "json");
      const deps = { zipMiles: env.ORS_KEY ? (a, b) => zipMiles(env.ORS_KEY, a, b) : null };
      const { state, reply } = await handle(msg.text, normalize(raw), deps);
      await env.STATE.put("state", JSON.stringify(state));
      await send(env, msg.chat.id, reply);
    } catch (e) {
      await send(env, msg.chat.id, "Bot error: " + (e && e.message ? e.message : String(e)));
    }
    return new Response("ok"); // always 200 so Telegram doesn't keep retrying
  },
};
