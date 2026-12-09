import { handle, handleCallback, normalize, KEYBOARD } from "./bot.js";
import { zipMiles } from "./ors.js";
import { readRateCon } from "./ratecon.js";
import { handleFinance, isFinanceHost } from "./finance/api.js";
import { processUpdate as ledgerUpdate, ConflictError } from "./ledger/telegram.js";
import { readState, readToken, tokenLookalikes, READ_PATH, LINK_TOKEN_KEY, FINANCE_PAGE, newLinkToken, financeLink } from "./finance/readState.js";

// Shown on /status, so it is easy to see which version Cloudflare is running.
const VERSION = "2026-12-09g /website link (Finance connects from Telegram)";

async function tg(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  return r.json().catch(() => ({ ok: false, description: "HTTP " + r.status }));
}
// inline: optional rows of buttons under the message (week/month/settings screens);
// without it the message carries the bottom keyboard (KEYBOARD).
const send = (env, chatId, text, inline) =>
  tg(env, "sendMessage", { chat_id: chatId, text, disable_web_page_preview: true, reply_markup: inline ? { inline_keyboard: inline } : KEYBOARD });
// Telegram refuses texts over 4,096 characters: send them in parts (buttons on the last).
async function sendAll(env, chatId, text, inline) {
  const parts = [];
  let t = String(text || " ");
  while (t.length > 4000) {
    let cut = t.lastIndexOf("\n", 4000);
    if (cut < 1000) cut = 4000;
    parts.push(t.slice(0, cut)); t = t.slice(cut).replace(/^\n+/, "");
  }
  parts.push(t);
  const ids = [];
  for (let i = 0; i < parts.length; i++) {
    const last = i === parts.length - 1;
    const r = await send(env, chatId, parts[i], last ? inline : undefined);
    if (!r.ok) return { ok: false, ids, error: r.description };
    ids.push(r.result.message_id);
  }
  return { ok: true, ids, last: ids.at(-1) };
}
// Deletes run side by side, not one after another.
const delAll = (env, chatId, ids) => Promise.all([...new Set(ids)].filter(Boolean).map((id) => del(env, chatId, id)));

// The bottom keyboard belongs to the bot's last plain message: if that message is
// deleted, Telegram hides the keyboard. So it stays until a new plain message replaces it.
// Returns the state's message list after a reply was sent.
function cleanUp(st, oldTrash, sent, inline) {
  const keep = inline ? (st.kbMsg && oldTrash.includes(st.kbMsg) ? st.kbMsg : null) : null;
  if (!inline) st.kbMsg = sent.last;
  // An inline screen with no known keyboard message: delete nothing this time.
  const remove = inline && !keep ? [] : oldTrash.filter((id) => id !== keep);
  st.trash = [...(inline && !keep ? oldTrash : keep ? [keep] : []), ...sent.ids];
  return remove;
}
const del = (env, chatId, id) => tg(env, "deleteMessage", { chat_id: chatId, message_id: id }); // fails quietly after 48 h

// No command list is registered with Telegram, so the chat has no "Menu" button:
// everything is done with the buttons. (Typed commands still work.)
async function removeMenu(env) {
  const a = await tg(env, "deleteMyCommands", {});
  const b = await tg(env, "setChatMenuButton", { menu_button: { type: "default" } });
  return a.ok && b.ok;
}

// GET /status: what is set up and what Telegram last reported. Shows no secret values.
async function status(env, origin) {
  const L = ["Worker is running.", "Version: " + VERSION];
  L.push("BOT_TOKEN: " + (env.BOT_TOKEN ? "set" : "MISSING"));
  L.push("WEBHOOK_SECRET: " + (env.WEBHOOK_SECRET ? "set" : "MISSING"));
  const owner = env.ALLOWED_CHAT_ID || (env.STATE && typeof env.STATE.get === "function" ? await env.STATE.get("owner") : null);
  L.push("Locked to owner: " + (owner ? "yes (private)" : "not yet - the first person to message the bot becomes the owner"));
  L.push("STATE storage: " + (env.STATE && typeof env.STATE.get === "function" ? "connected" : "MISSING (add a KV binding named STATE)"));
  L.push("WRITER: " + writerOf(env) + (env.DB ? " (D1 bound)" : " (no D1)"));
  const rt = readToken(env), near = tokenLookalikes(env);
  L.push("FINANCE_READ_TOKEN: " + (rt ? (rt.length >= 32 ? "set (" + rt.length + " characters)" : "TOO SHORT (" + rt.length + " characters, need 32+)")
    : near.length ? "not set - but found " + near.map((n) => '"' + n + '"').join(", ") + ": rename it to exactly FINANCE_READ_TOKEN"
    : "not set (Finance page cannot read)"));
  const lt = env.STATE && typeof env.STATE.get === "function" ? await env.STATE.get(LINK_TOKEN_KEY) : null;
  L.push("Website link (/website in Telegram): " + (lt ? "made - the Finance page can read" : "not made yet - send /website to the bot"));
  // Names only, never values: shows what this running Worker can see (build-only settings are not here).
  L.push("Settings this Worker sees: " + (Object.keys(env).filter((k) => typeof env[k] === "string").sort().join(", ") || "none"));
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
  if (env.STATE && typeof env.STATE.get === "function") L.push("Last problem checking Telegram: " + ((await env.STATE.get("lastpoll")) || "none"));
  return new Response(L.join("\n"), { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

// One incoming Telegram message -> reply. Used by both polling and the webhook.
// /website: the bot makes a new read token itself (kept in its own storage, replacing the old one, so older links stop
// working) and replies with a link that connects the Finance page. No Cloudflare settings needed.
async function connectWebsite(env, chat) {
  const bot = String(env.PUBLIC_URL || "").trim().replace(/\/+$/, "");
  if (!/^https:\/\//.test(bot)) return send(env, chat, "PUBLIC_URL is not set on this Worker, so I can't make the link.");
  const token = newLinkToken();
  await env.STATE.put(LINK_TOKEN_KEY, token);
  const link = financeLink(env.FINANCE_PAGE_URL || FINANCE_PAGE, bot, token);
  return send(env, chat, "Tap the button to connect the Finance page to your loads. Any older link stops working now.\n\n" +
    "If the website app on your home screen doesn't connect from the button, open Finance there and paste this as the Read token:\n" + token +
    "\n\nKeep this private: anyone with it can see your loads (not change them). Send /website again to replace it.",
    [[{ text: "🌐 Open Finance", url: link }]]);
}

async function processMessage(env, msg) {
  if (!msg) return;
  const chat = String(msg.chat.id);
  // Forwarded loads may come as a photo/file with the text in its caption.
  const text = typeof msg.text === "string" ? msg.text : typeof msg.caption === "string" ? msg.caption : null;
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
  if (text && /^\/(website|finance)(@\w+)?$/i.test(text.trim())) { await connectWebsite(env, chat); return; }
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
      const mark = `${chat}:${msg.message_id}`;
      const prev = await env.STATE.get("pdfwork");
      const retry = prev && prev.split("|")[0] === mark; // the last try at this PDF was cut off
      if (retry) await env.STATE.delete("pdfwork");
      else if ((doc.file_size || 0) <= 20e6) {
        await env.STATE.put("pdfwork", mark + "|" + Date.now()); // cleared when done; see checkStuckPdf()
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
    // Reply first; then keep the chat clean (old bot messages and the user's own go).
    const sent = await sendAll(env, chat, [...notices, res.reply].join("\n\n— — —\n\n"), res.inline);
    if (!sent.ok) {
      res.state.trash = [...oldTrash, ...sent.ids];
      await env.STATE.put("state", JSON.stringify(res.state));
      await send(env, chat, "Bot error: Telegram refused the reply (" + (sent.error || "unknown") + ").");
      return;
    }
    const remove = cleanUp(res.state, oldTrash, sent, res.inline);
    await Promise.all([env.STATE.put("state", JSON.stringify(res.state)), delAll(env, chat, [...remove, msg.message_id])]);
  } catch (e) {
    await send(env, chat, "Bot error: " + (e && e.message ? e.message : String(e)));
  }
}

// A tap on a week/month button under a message: show the choice in that same message.
async function processCallback(env, q) {
  if (!q || !q.message) return;
  const chat = String(q.message.chat.id);
  const answered = tg(env, "answerCallbackQuery", { callback_query_id: q.id }); // stops the spinner; runs alongside
  const [owner, raw] = await Promise.all([
    env.ALLOWED_CHAT_ID ? String(env.ALLOWED_CHAT_ID) : env.STATE.get("owner"),
    env.STATE.get("state"),
  ]);
  if (chat !== owner) { await answered; return; }
  try {
    const res = handleCallback(q.data || "", raw ? JSON.parse(raw) : null);
    const st = res.state;
    const here = q.message.message_id;
    if (res.fresh) {
      // ◀ Back / ✖ Close: a new plain message brings the bottom keyboard back.
      const sent = await sendAll(env, chat, res.reply);
      if (sent.ok) {
        const old = st.trash.includes(here) ? st.trash : [...st.trash, here];
        await delAll(env, chat, cleanUp(st, old, sent, null));
      }
    } else {
      const body = { chat_id: chat, message_id: here, text: res.reply, disable_web_page_preview: true };
      if (res.inline) body.reply_markup = { inline_keyboard: res.inline };
      const r = await tg(env, "editMessageText", body);
      if (!r.ok && !/not modified/i.test(r.description || "")) {
        const sent = await sendAll(env, chat, res.reply, res.inline);
        if (sent.ok) st.trash.push(...sent.ids);
      }
    }
    await answered;
    // Save only if something changed (settings taps); browsing weeks/months writes nothing.
    const out = JSON.stringify(st);
    if (out !== raw) await env.STATE.put("state", out);
  } catch (e) {
    await send(env, chat, "Bot error: " + (e && e.message ? e.message : String(e)));
  }
}

// WRITER selects the single primary writer: "kv" (this bot, default), "d1", or "paused" (cutover window: nothing is written).
// The D1 ledger (src/ledger) still follows the original one-open-week bot: keep WRITER = "kv" until it is
// ported to calendar weeks (docs/CUTOVER.md).
const writerOf = (env) => (env.WRITER === "d1" || env.WRITER === "paused" ? env.WRITER : "kv");

async function viaD1(env, update, msg) {
  const deps = { send: async (text) => {
    const r = await send(env, msg.chat.id, text);
    if (!r.ok) throw new Error("telegram send failed: " + (r.description || "?"));
  }, zipMiles: env.ORS_KEY ? (a, b) => zipMiles(env.ORS_KEY, a, b) : null };
  try {
    await ledgerUpdate(env.DB, update, deps);
    return new Response("ok");
  } catch (e) {
    if (e instanceof ConflictError) await send(env, msg.chat.id, "Busy right now. Nothing was saved. Please send that again.");
    else if (/telegram send failed/.test(String(e && e.message))) return new Response("retry", { status: 500 }); // saved; Telegram redelivers and the stored reply is re-sent
    else await send(env, msg.chat.id, "Could not save. Nothing was changed. Please send that again.");
    return new Response("ok");
  }
}

// One update from Telegram (webhook or polling) -> the writer in charge.
async function route(env, u) {
  const writer = writerOf(env);
  if (writer === "kv") {
    if (u.callback_query) await processCallback(env, u.callback_query);
    else await processMessage(env, u.message);
    return new Response("ok");
  }
  const msg = u.message || u.callback_query?.message;
  if (!msg) return new Response("ok");
  if (u.callback_query) await tg(env, "answerCallbackQuery", { callback_query_id: u.callback_query.id });
  const owner = env.ALLOWED_CHAT_ID ? String(env.ALLOWED_CHAT_ID) : env.STATE ? await env.STATE.get("owner") : null;
  if (!owner || String(msg.chat.id) !== owner) return new Response("ok");
  if (writer === "paused") {
    await send(env, msg.chat.id, "Maintenance for a few minutes. Nothing was saved. Please send that again shortly.");
    return new Response("ok");
  }
  // d1: typed text only (the ledger has no buttons or PDF reading yet)
  if (!env.DB || !Number.isInteger(u.update_id) || !u.message || typeof u.message.text !== "string") return new Response("ok");
  return viaD1(env, u, u.message);
}

// The free plan allows 1,000 storage writes a day, so nothing is written while the
// bot is idle. A polling problem is noted at most once an hour (for /status).
async function noteProblem(env, err) {
  const prev = JSON.parse((await env.STATE.get("lastpoll")) || "null");
  if (prev && prev.err === String(err) && Date.now() - Date.parse(prev.at) < 3600e3) return;
  await env.STATE.put("lastpoll", JSON.stringify({ at: new Date().toISOString(), err: String(err) }));
}

// A PDF that was being read when its run was cut off (older than 2 minutes).
async function checkStuckPdf(env) {
  const stuck = await env.STATE.get("pdfwork");
  if (!stuck) return;
  const [mark, at] = stuck.split("|");
  if (at && Date.now() - Number(at) < 120e3) return;
  await env.STATE.delete("pdfwork");
  await send(env, mark.split(":")[0], "I couldn't finish reading that PDF. Reply with the rate (just a number).");
}

const WEBHOOK = (env, origin) => ({
  url: origin + "/webhook", secret_token: env.WEBHOOK_SECRET,
  allowed_updates: ["message", "callback_query"],
  max_connections: 1, // one update at a time, so two messages never edit the data at once
});
// Instant delivery: Telegram sends each message to the Worker the moment it arrives.
// Checked every minute; true when the webhook is in place and working.
async function ensureWebhook(env) {
  if (!env.WEBHOOK_SECRET || !env.PUBLIC_URL) return false;
  const origin = env.PUBLIC_URL.replace(/\/+$/, "");
  const info = (await tg(env, "getWebhookInfo")).result || {};
  if (info.url === origin + "/webhook") {
    // Telegram can't reach the Worker and messages are piling up: fall back to polling for now.
    const failing = info.last_error_date && Date.now() / 1000 - info.last_error_date < 600 && info.pending_update_count > 0;
    if (!failing) return true;
    await noteProblem(env, "webhook: " + info.last_error_message);
    await tg(env, "deleteWebhook", {});
    return false;
  }
  if (info.last_error_date && Date.now() / 1000 - info.last_error_date < 600) return false; // just fell back
  const r = await tg(env, "setWebhook", WEBHOOK(env, origin));
  if (!r.ok) { await noteProblem(env, "setWebhook: " + r.description); return false; }
  return true;
}

// Polling (backup when the webhook can't be used): the Worker asks Telegram for new
// messages (every minute by cron, long-polling for most of that minute).
async function poll(env, budgetMs) {
  const end = Date.now() + budgetMs;
  let offset = parseInt((await env.STATE.get("offset")) || "0", 10);
  while (Date.now() < end - 5000) {
    const wait = Math.max(1, Math.min(20, Math.floor((end - Date.now() - 5000) / 1000)));
    const r = await tg(env, "getUpdates", { offset, timeout: wait, allowed_updates: ["message", "callback_query"] });
    if (!r.ok) { await noteProblem(env, r.description); break; } // e.g. a webhook is set: then Telegram pushes instead
    for (const u of r.result) {
      offset = u.update_id + 1;
      await env.STATE.put("offset", String(offset));
      await route(env, u);
    }
  }
  // Tell Telegram the last ones were handled, so the next run doesn't get them again.
  await tg(env, "getUpdates", { offset, timeout: 0, limit: 1 });
}

export default {
  async scheduled(event, env, ctx) {
    try {
      if (!env.BOT_TOKEN || !env.STATE) return;
      if ((await env.STATE.get("cmds")) !== "none") {
        if (await removeMenu(env)) await env.STATE.put("cmds", "none");
      }
      await checkStuckPdf(env);
      if (await ensureWebhook(env)) return; // messages arrive by webhook: nothing to poll
      await poll(env, 55000);
    } catch (e) {
      if (env.STATE) await noteProblem(env, "crash: " + String(e && e.stack || e)).catch(() => {});
    }
  },
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === READ_PATH) return readState(req, env);
    const fin = await handleFinance(req, env);
    if (fin) return fin;
    // the Finance frontend is served only on the owner hostname (which Cloudflare Access protects)
    if (req.method === "GET" && isFinanceHost(req, env) && env.ASSETS) return env.ASSETS.fetch(req);
    if (req.method === "GET" && url.pathname === "/status") return status(env, url.origin);
    if (req.method === "GET" && url.pathname === "/setup") {
      if (!env.BOT_TOKEN || !env.WEBHOOK_SECRET) return new Response("Add BOT_TOKEN and WEBHOOK_SECRET as secrets first.", { status: 400 });
      await removeMenu(env);
      const r = await tg(env, "setWebhook", WEBHOOK(env, url.origin));
      return new Response(r.ok ? "Telegram is connected. Send your bot a message." : "Telegram said: " + r.description + "\n\nNo problem: the bot also checks for messages by itself every minute.");
    }
    if (req.method !== "POST" || url.pathname !== "/webhook") return new Response("ok");
    if (req.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET) return new Response("no", { status: 403 });
    const update = await req.json();
    return route(env, update); // 200 so Telegram doesn't keep retrying (D1: 500 only to resend a saved reply)
  },
};
