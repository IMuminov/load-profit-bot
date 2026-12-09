export const SECURITY_HEADERS = {
  "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
};
export const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS, ...extra } });
export class ApiError extends Error {
  constructor(status, code, message, extra) { super(message); this.status = status; this.code = code; this.extra = extra; }
}
export const errorResponse = (e) =>
  e instanceof ApiError ? json({ error: e.code, message: e.message, ...(e.extra || {}) }, e.status) : json({ error: "server_error", message: "Something went wrong" }, 500);

export const clampInt = (v, def, min, max) => {
  if (v == null || v === "") return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new ApiError(400, "bad_request", `Expected an integer from ${min} to ${max}`);
  return n;
};
export const str = (v, max, name, { required = false } = {}) => {
  if (v == null || v === "") { if (required) throw new ApiError(400, "bad_request", `${name} is required`); return null; }
  if (typeof v !== "string" || v.length > max) throw new ApiError(400, "bad_request", `${name} must be text up to ${max} characters`);
  return v;
};
export async function readJson(req) {
  if (!/^application\/json/i.test(req.headers.get("Content-Type") || "")) throw new ApiError(415, "unsupported", "Send JSON");
  const text = await req.text();
  if (text.length > 20_000) throw new ApiError(413, "too_large", "Body too large");
  try { return JSON.parse(text); } catch { throw new ApiError(400, "bad_request", "Invalid JSON"); }
}
