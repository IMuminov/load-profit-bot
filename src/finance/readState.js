// GET /finance-read/state — read-only copy of the bot's stored state (in the page's one-open-week shape, see legacyView.js) for the Finance page on GitHub Pages.
// Bearer token (FINANCE_READ_TOKEN secret, ≥ 32 chars) + CORS only for allowed origins. No writes, no caching.
import { legacyView } from "./legacyView.js";

const DEFAULT_ORIGINS = "https://imuminov.github.io";
export const READ_PATH = "/finance-read/state";
/** KV key of the read token the bot creates on /website (a new one replaces the old). */
export const LINK_TOKEN_KEY = "finance_link_token";
/** The Finance page; the link carries the bot address and token after "#", which browsers never send to a server. */
export const FINANCE_PAGE = "https://imuminov.github.io/Elevation-profile/";

/** New random read token (48 hex characters). */
export function newLinkToken() {
  const b = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

/** One-tap link that connects the Finance page to this bot. */
export const financeLink = (page, botUrl, token) => `${page}#bot=${encodeURIComponent(botUrl)}&token=${token}`;

const allowed = (env) => (env.FINANCE_ALLOWED_ORIGINS || DEFAULT_ORIGINS).split(",").map((s) => s.trim()).filter(Boolean);

function cors(req, env) {
  const origin = req.headers.get("Origin");
  if (!origin || !allowed(env).includes(origin)) return {};
  return { "Access-Control-Allow-Origin": origin, "Vary": "Origin", "Access-Control-Allow-Headers": "Authorization", "Access-Control-Allow-Methods": "GET", "Access-Control-Max-Age": "600" };
}

function sameToken(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** The read token as stored, without the spaces or line break a paste can add. */
export const readToken = (env) => (typeof env.FINANCE_READ_TOKEN === "string" ? env.FINANCE_READ_TOKEN.trim() : "");

/** Settings whose name is almost FINANCE_READ_TOKEN (other case, spaces, dashes): names only, never values. */
export const tokenLookalikes = (env) => Object.keys(env).filter((k) => k !== "FINANCE_READ_TOKEN" &&
  /^financereadtoken$/.test(k.toLowerCase().replace(/[^a-z]/g, "")));

export async function readState(req, env) {
  const c = cors(req, env);
  const res = (body, status = 200) => new Response(JSON.stringify(body), {
    status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...c },
  });
  if (req.method === "OPTIONS") return new Response(null, { status: c["Access-Control-Allow-Origin"] ? 204 : 403, headers: c });
  if (req.method !== "GET") return res({ error: "method_not_allowed" }, 405);
  const t = readToken(env);
  const hasStore = !!env.STATE && typeof env.STATE.get === "function";
  // Tokens the bot made itself when the owner sent /website in Telegram (KV), and the optional dashboard secret.
  const tokens = [hasStore ? String((await env.STATE.get(LINK_TOKEN_KEY)) || "").trim() : "", t.length >= 32 ? t : ""].filter((x) => x.length >= 32);
  if (!tokens.length) {
    const near = tokenLookalikes(env);
    return res({ error: "not_configured", message: near.length
      ? `The bot has a setting named ${near.map((n) => `"${n}"`).join(", ")}, but it must be named exactly FINANCE_READ_TOKEN. Or simply send /website to the bot in Telegram.`
      : "The bot has no read token yet. Send /website to the bot in Telegram and open the link it replies with." }, 503);
  }
  const auth = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!tokens.some((x) => sameToken(auth, x))) return res({ error: "unauthorized", message: "Wrong read token. Send /website to the bot in Telegram for a new link." }, 401);
  if (!env.STATE || typeof env.STATE.get !== "function") return res({ error: "no_storage", message: "KV binding STATE is missing" }, 503);
  const state = await env.STATE.get("state", "json");
  return res({ state: legacyView(state), writer: env.WRITER || "kv", read_at: new Date().toISOString() });
}
