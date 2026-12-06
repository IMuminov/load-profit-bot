import { handle, normalize } from "./bot.js";
import { zipMiles } from "./ors.js";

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

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === "/status") return status(env, url.origin);
    // GET /setup: point Telegram at this Worker with its own secret. Harmless to repeat.
    if (req.method === "GET" && url.pathname === "/setup") {
      if (!env.BOT_TOKEN || !env.WEBHOOK_SECRET) return new Response("Add BOT_TOKEN and WEBHOOK_SECRET as secrets first.", { status: 400 });
      const r = await tg(env, "setWebhook", { url: url.origin + "/webhook", secret_token: env.WEBHOOK_SECRET, allowed_updates: ["message"] });
      return new Response(r.ok ? "Telegram is connected. Send your bot a message." : "Telegram said: " + r.description);
    }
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
