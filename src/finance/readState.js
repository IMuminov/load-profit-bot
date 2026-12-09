// GET /finance-read/state — read-only copy of the bot's stored state (in the page's one-open-week shape, see legacyView.js) for the Finance page on GitHub Pages.
// Bearer token (FINANCE_READ_TOKEN secret, ≥ 32 chars) + CORS only for allowed origins. No writes, no caching.
import { legacyView } from "./legacyView.js";

const DEFAULT_ORIGINS = "https://imuminov.github.io";
export const READ_PATH = "/finance-read/state";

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
  if (!t) {
    const near = tokenLookalikes(env);
    return res({ error: "not_configured", message: near.length
      ? `The bot has a setting named ${near.map((n) => `"${n}"`).join(", ")}, but it must be named exactly FINANCE_READ_TOKEN. Rename it in Cloudflare and deploy.`
      : "The bot has no FINANCE_READ_TOKEN secret. Add it on this Worker in Cloudflare (Settings → Variables and Secrets, type Secret, not under Build) and deploy." }, 503);
  }
  if (t.length < 32) return res({ error: "not_configured", message: `The bot's FINANCE_READ_TOKEN is only ${t.length} characters; it needs 32 or more. Paste the whole token again in Cloudflare and deploy.` }, 503);
  const auth = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!sameToken(auth, t)) return res({ error: "unauthorized", message: "Wrong read token" }, 401);
  if (!env.STATE || typeof env.STATE.get !== "function") return res({ error: "no_storage", message: "KV binding STATE is missing" }, 503);
  const state = await env.STATE.get("state", "json");
  return res({ state: legacyView(state), writer: env.WRITER || "kv", read_at: new Date().toISOString() });
}
