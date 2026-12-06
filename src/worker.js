import { handle, handleCallback, normalize, KEYBOARD } from "./bot.js";
import { zipMiles } from "./ors.js";
import { readRateCon } from "./ratecon.js";

async function tg(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  return r.json().catch(() => ({ ok: false, description: "HTTP " + r.status }));
}
// inline: optional rows of buttons under the message (week/month pickers).
const send = (env, chatId, text, inline) =>
  tg(env, "sendMessage", { chat_id: chatId, text, disable_web_page_preview: true, reply_markup: inline ? { inline_keyboard: inline } : KEYBOARD });
const del = (env, chatId, id) => tg(env, "deleteMessage", { chat_id: chatId, message_id: id }); // fails quietly after 48 h

const COMMANDS = [
  ["week", "This week (last week on Mondays)"], ["days", "Days worked: /days 3"], ["deposit", "Deposit on/off this week"],
  ["rate", "Set rate of last load"], ["miles", "Set miles of last load"], ["remove", "Remove load N"], ["lastweek", "Last week"],
  ["clearweek", "Remove all loads this week"], ["undo", "Undo /clearweek"], ["history", "Past weeks"], ["set", "Change a setting"], ["fixed", "Fixed costs"], ["help", "How to use"],
];

// GET /status: what is set up and what Telegram last reported. Shows no secret values.
async function status(env, origin) {
  const L = ["Worker is running."];
  L.push("BOT_TOKEN: " + (env.BOT_TOKEN ? "set" : "MISSING"));
  L.push("WEBHOOK_SECRET: " + (env.WEBHOOK_SECRET ? "set" : "MISSING"));
  const owner = env.ALLOWED_CHAT_ID || (env.STATE && typeof env.STATE.get === "function" ? await env.STATE.get("owner") : null);
  L.push("Locked to owner: " + (owner ? "yes (private)" : "not yet - the first person to message the bot becomes the owner"));
  L.push("STATE storage: " + (env.STATE && typeof env.STATE.get === "function" ? "connected" : "MISSING (add a KV binding named STATE)"));
  if (env.BOT_TOKEN) {
    const me = await tg(env, "getMe");
    L.push("Bot token valid: " + (me.ok ? "yes (@" + me.result.username + ")" : "NO - " + me.description));
    if (me.ok) {
      const w = await tg(env, "getWebhookInfo");
      const i = w.result || {};
      const expected = origin + "/webhook";
      L.push("Delivery: " + (i.url ? (i.url === expected ? "webhook (instant)" : "webhook set to a WRONG address: " + i.url) : "polling (the bot checks Telegram every minute)"));
      L.push("Waiting messages: " + (i.pending_update_count ?? "?"));
      if (i.last_error_message) {
        L.push("Last Telegram error: " + i.last_error_message + (i.last_error_date ? " (" + new Date(i.last_error_date * 1000).toISOString() + ")" : ""));
        if (/403/.test(i.last_error_message)) L.push("-> 403 means WEBHOOK_SECRET in Cloudflare differs from the one used to connect. Re-enter it, deploy, connect again.");
      } else L.push("Last Telegram error: none");
    }
  }
  if (env.STATE && typeof env.STATE.get === "function") L.push("Last check: " + ((await env.STATE.get("lastpoll")) || "none yet"));
  return new Response(L.join("\n"), { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

// One incoming Telegram message -> reply. Used by both polling and the webhook.
async function processMessage(env, msg) {
  if (!msg) return;
  const chat = String(msg.chat.id);
  // Forwarded loads may come as a photo/file with the text in its caption.
  const text = typeof msg.text === "string" ? msg.text : typeof msg.caption === "string" ? msg.caption : null;
  if (env.STATE && typeof env.STATE.put === "function") {
    // Diagnostics only: which kind of message arrived (no content stored).
    await env.STATE.put("lastmsg", JSON.stringify({ at: new Date().toISOString(), keys: Object.keys(msg).filter((k) => !["chat", "from"].includes(k)), len: text ? text.length : 0 }));
  }
  if (!env.STATE || typeof env.STATE.get !== "function") {
    await send(env, chat, "Bot error: storage STATE is not connected.");
    return;
  }
  // Owner: ALLOWED_CHAT_ID if set, else the first chat that ever wrote (saved in storage).
  let owner = env.ALLOWED_CHAT_ID ? String(env.ALLOWED_CHAT_ID) : await env.STATE.get("owner");
  if (!owner) {
    await env.STATE.put("owner", chat);
    owner = chat;
    await send(env, chat, "This bot is now locked to you. No one else will get answers.\n\nForward a load message to start, or send /help.");
    if (!text || text.trim().toLowerCase() === "/start" || /^(hi|hello)$/i.test(text.trim())) return;
  }
  if (chat !== owner) return;
  const doc = msg.document;
  const isPdf = !!doc && (doc.mime_type === "application/pdf" || /\.pdf$/i.test(doc.file_name || ""));
  try {
    const st = normalize(await env.STATE.get("state", "json"));
    const oldTrash = st.trash;
    st.trash = [];
    const deps = { zipMiles: env.ORS_KEY ? (a, b) => zipMiles(env.ORS_KEY, a, b) : null };
    let res = null;
    const notices = [];
    if (text) { res = await handle(text, st, deps); notices.push(...res.notices); }
    if (isPdf) {
      let rateCon = { loadNo: null, rate: null };
      if ((doc.file_size || 0) <= 20e6) {
        await env.STATE.put("pdfwork", chat); // cleared when done; see poll()
        try {
          const f = await tg(env, "getFile", { file_id: doc.file_id });
          if (f.ok) {
            const r = await fetch(`https://api.telegram.org/file/bot${env.BOT_TOKEN}/${f.result.file_path}`);
            if (r.ok) rateCon = await readRateCon(await r.arrayBuffer());
          }
        } catch {}
        await env.STATE.delete("pdfwork");
      }
      res = await handle("", res ? res.state : st, { ...deps, rateCon });
      notices.push(...res.notices);
    }
    if (!res) res = { state: st, reply: "I can read load messages (text) and rate confirmation PDFs. Forward one of those, or tap a button below." };
    // Keep the chat clean: only the bot's latest message stays.
    for (const id of oldTrash) await del(env, chat, id);
    await del(env, chat, msg.message_id);
    const sent = await send(env, chat, [...notices, res.reply].join("\n\n— — —\n\n"), res.inline);
    if (sent.ok) res.state.trash.push(sent.result.message_id);
    await env.STATE.put("state", JSON.stringify(res.state));
  } catch (e) {
    await send(env, chat, "Bot error: " + (e && e.message ? e.message : String(e)));
  }
}

// A tap on a week/month button under a message: show the choice in that same message.
async function processCallback(env, q) {
  if (!q || !q.message) return;
  const chat = String(q.message.chat.id);
  const owner = env.ALLOWED_CHAT_ID ? String(env.ALLOWED_CHAT_ID) : await env.STATE.get("owner");
  await tg(env, "answerCallbackQuery", { callback_query_id: q.id });
  if (chat !== owner) return;
  try {
    const res = handleCallback(q.data || "", await env.STATE.get("state", "json"));
    const body = { chat_id: chat, message_id: q.message.message_id, text: res.reply, disable_web_page_preview: true };
    if (res.inline) body.reply_markup = { inline_keyboard: res.inline };
    const r = await tg(env, "editMessageText", body);
    if (!r.ok && !/not modified/i.test(r.description || "")) {
      const sent = await send(env, chat, res.reply, res.inline);
      const st = normalize(await env.STATE.get("state", "json"));
      if (sent.ok) { st.trash.push(sent.result.message_id); await env.STATE.put("state", JSON.stringify(st)); }
    }
  } catch (e) {
    await send(env, chat, "Bot error: " + (e && e.message ? e.message : String(e)));
  }
}

// Polling: the Worker asks Telegram for new messages (runs every minute by cron,
// and long-polls for most of that minute so replies come within seconds).
async function poll(env, budgetMs) {
  const end = Date.now() + budgetMs;
  if ((await env.STATE.get("cmds")) !== "v2") {
    const r = await tg(env, "setMyCommands", { commands: COMMANDS.map(([command, description]) => ({ command, description })) });
    if (r.ok) await env.STATE.put("cmds", "v2");
  }
  // A PDF that was being read when the last run was cut off.
  const stuck = await env.STATE.get("pdfwork");
  if (stuck) {
    await env.STATE.delete("pdfwork");
    await send(env, stuck, "I couldn't finish reading that PDF. Reply with the rate (just a number).");
  }
  let offset = parseInt((await env.STATE.get("offset")) || "0", 10);
  while (Date.now() < end - 5000) {
    const wait = Math.max(1, Math.min(20, Math.floor((end - Date.now() - 5000) / 1000)));
    const r = await tg(env, "getUpdates", { offset, timeout: wait, allowed_updates: ["message", "callback_query"] });
    await env.STATE.put("lastpoll", JSON.stringify({ at: new Date().toISOString(), ok: r.ok, n: r.ok ? r.result.length : 0, err: r.ok ? null : r.description }));
    if (!r.ok) break; // e.g. a webhook is set: then Telegram pushes instead
    for (const u of r.result) {
      offset = u.update_id + 1;
      await env.STATE.put("offset", String(offset));
      if (u.callback_query) await processCallback(env, u.callback_query);
      else await processMessage(env, u.message);
    }
  }
}

export default {
  async scheduled(event, env, ctx) {
    try {
      if (env.BOT_TOKEN && env.STATE) await poll(env, 55000);
    } catch (e) {
      if (env.STATE) await env.STATE.put("lastpoll", JSON.stringify({ at: new Date().toISOString(), crash: String(e && e.stack || e) }));
    }
  },
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === "/status") return status(env, url.origin);
    if (req.method === "GET" && url.pathname === "/setup") {
      if (!env.BOT_TOKEN || !env.WEBHOOK_SECRET) return new Response("Add BOT_TOKEN and WEBHOOK_SECRET as secrets first.", { status: 400 });
      const r = await tg(env, "setWebhook", { url: url.origin + "/webhook", secret_token: env.WEBHOOK_SECRET, allowed_updates: ["message", "callback_query"] });
      return new Response(r.ok ? "Telegram is connected. Send your bot a message." : "Telegram said: " + r.description + "\n\nNo problem: the bot also checks for messages by itself every minute.");
    }
    if (req.method !== "POST" || url.pathname !== "/webhook") return new Response("ok");
    if (req.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET) return new Response("no", { status: 403 });
    const update = await req.json();
    if (update.callback_query) await processCallback(env, update.callback_query);
    else await processMessage(env, update.message);
    return new Response("ok"); // always 200 so Telegram doesn't keep retrying
  },
};
