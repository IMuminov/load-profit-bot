import { createD1 } from "./d1.mjs";
import { processUpdate } from "../src/ledger/telegram.js";
import { handleFinance } from "../src/finance/api.js";
import { verifyAccess, resetJwksCache } from "../src/finance/auth.js";

export const LOAD = (no, miles = 870, del = "12-06-2026 18:30") => `Broker: TRAFFIX

Load# ${no}
1️⃣PU:  12-06-2026 asap

📍80 COUNTY RD JERSEY CITY, NJ 07097

2️⃣ DEL: ${del}

📍2201 E COLLEGE AVE OAK CREEK, WI 53154

❕DH: 0 miles ❕
❕Loaded: ${miles} miles ❕
❕Overall:  ${miles}miles❕`;

export const NOW = Date.parse("2026-12-09T15:00:00Z");
export const ENV_BASE = { FINANCE_HOST: "fin.test", ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com", ACCESS_AUD: "aud123", OWNER_EMAIL: "owner@example.com" };

const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const enc = (o) => b64u(new TextEncoder().encode(JSON.stringify(o)));

export async function makeSigner() {
  const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = { ...(await crypto.subtle.exportKey("jwk", publicKey)), kid: "k1", alg: "RS256" };
  const sign = async (claims = {}, { alg = "RS256", kid = "k1" } = {}) => {
    const head = enc({ alg, kid, typ: "JWT" });
    const body = enc({ iss: `https://${ENV_BASE.ACCESS_TEAM_DOMAIN}`, aud: [ENV_BASE.ACCESS_AUD], email: ENV_BASE.OWNER_EMAIL, exp: Math.floor(NOW / 1000) + 600, ...claims });
    const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(head + "." + body));
    return `${head}.${body}.${b64u(sig)}`;
  };
  return { sign, fetchJwks: async () => ({ keys: [jwk] }) };
}

export async function rig() {
  resetJwksCache();
  const db = createD1();
  const signer = await makeSigner();
  const sent = [];
  let id = 1000;
  const tg = (text, o = {}) => processUpdate(db, { update_id: o.id ?? ++id, message: { chat: { id: 7 }, text, reply_to_message: o.replyTo ? { text: o.replyTo } : undefined } }, { send: async (t) => { sent.push(t); }, now: NOW });
  const env = { ...ENV_BASE, DB: db };
  const verify = (r, e) => verifyAccess(r, e, { fetchJwks: signer.fetchJwks, now: NOW });
  const api = async (method, path, body, { host = "fin.test", token, headers = {} } = {}) => {
    const tk = token === undefined ? await signer.sign() : token;
    const h = { ...(tk ? { "Cf-Access-Jwt-Assertion": tk } : {}), ...(body ? { "Content-Type": "application/json" } : {}), ...headers };
    const res = await handleFinance(new Request(`https://${host}/api/finance/${path}`, { method, headers: h, body: body ? JSON.stringify(body) : undefined }), env, { now: NOW, verify });
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, body: res.headers.get("Content-Type")?.includes("json") ? JSON.parse(text) : null };
  };
  return { db, sent, tg, api, signer, env, verify };
}
