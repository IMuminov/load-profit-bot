import { handle, normalize } from "./bot.js";
import { zipMiles } from "./ors.js";

async function send(env, chatId, text) {
  await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
  });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method !== "POST" || url.pathname !== "/webhook") return new Response("ok");
    if (req.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET) return new Response("no", { status: 403 });

    const update = await req.json();
    const msg = update.message;
    if (!msg || typeof msg.text !== "string") return new Response("ok");

    // Only the owner may use the bot. Until ALLOWED_CHAT_ID is set, tell the sender their id.
    if (!env.ALLOWED_CHAT_ID) {
      await send(env, msg.chat.id, `Your chat id is ${msg.chat.id}. Save it as the ALLOWED_CHAT_ID secret, then redeploy.`);
      return new Response("ok");
    }
    if (String(msg.chat.id) !== String(env.ALLOWED_CHAT_ID)) return new Response("ok");

    const raw = await env.STATE.get("state", "json");
    const deps = { zipMiles: env.ORS_KEY ? (a, b) => zipMiles(env.ORS_KEY, a, b) : null };
    const { state, reply } = await handle(msg.text, normalize(raw), deps);
    await env.STATE.put("state", JSON.stringify(state));
    await send(env, msg.chat.id, reply);
    return new Response("ok");
  },
};
