// Cloudflare Access: verify the signed JWT at the API (never trust headers alone) and require the owner's identity.
const b64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const json = (s) => JSON.parse(new TextDecoder().decode(b64(s)));

let jwksCache = { at: 0, keys: null, team: "" };
async function getKeys(team, fetchJwks) {
  if (jwksCache.keys && jwksCache.team === team && Date.now() - jwksCache.at < 10 * 60_000) return jwksCache.keys;
  const keys = (await fetchJwks(`https://${team}/cdn-cgi/access/certs`)).keys;
  jwksCache = { at: Date.now(), keys, team };
  return keys;
}
export const resetJwksCache = () => { jwksCache = { at: 0, keys: null, team: "" }; };

const defaultFetchJwks = async (url) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error("jwks " + r.status);
  return r.json();
};

/** Returns { ok: true, email } or { ok: false, reason }. env: ACCESS_TEAM_DOMAIN, ACCESS_AUD, OWNER_EMAIL. */
export async function verifyAccess(req, env, { fetchJwks = defaultFetchJwks, now = Date.now() } = {}) {
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD || !env.OWNER_EMAIL) return { ok: false, reason: "access not configured" };
  const token = req.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return { ok: false, reason: "missing token" };
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, reason: "malformed token" };
  try {
    const header = json(parts[0]);
    if (header.alg !== "RS256") return { ok: false, reason: "bad alg" };
    const jwk = (await getKeys(env.ACCESS_TEAM_DOMAIN, fetchJwks)).find((k) => k.kid === header.kid);
    if (!jwk) return { ok: false, reason: "unknown key" };
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const good = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64(parts[2]), new TextEncoder().encode(parts[0] + "." + parts[1]));
    if (!good) return { ok: false, reason: "bad signature" };
    const p = json(parts[1]);
    const aud = Array.isArray(p.aud) ? p.aud : [p.aud];
    if (!aud.includes(env.ACCESS_AUD)) return { ok: false, reason: "bad audience" };
    if (p.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) return { ok: false, reason: "bad issuer" };
    const t = now / 1000;
    if (!(p.exp > t) || (p.nbf && p.nbf > t + 60)) return { ok: false, reason: "expired" };
    if (String(p.email || "").toLowerCase() !== env.OWNER_EMAIL.toLowerCase()) return { ok: false, reason: "not the owner" };
    return { ok: true, email: p.email };
  } catch {
    return { ok: false, reason: "invalid token" };
  }
}
