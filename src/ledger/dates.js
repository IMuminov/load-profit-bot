export const DEFAULT_TZ = "America/New_York";

/** YYYY-MM-DD of an instant (ms or Date) in an IANA timezone. */
export function dateInTz(instant, tz = DEFAULT_TZ) {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(instant));
  return p; // en-CA yields YYYY-MM-DD
}

export function isIsoDate(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function addDays(iso, n) {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Legacy bot text like "12-06-2026 18:30" or "12-06-2026 asap" (MM-DD-YYYY) -> ISO date, else null. */
export function parseLoadDate(text) {
  const m = String(text || "").match(/\b(\d{1,2})[-/](\d{1,2})[-/](\d{4})\b/);
  if (!m) return null;
  const iso = `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  return isIsoDate(iso) ? iso : null;
}

export function monthRange(iso) {
  const [y, m] = iso.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, "0");
  return { start: `${y}-${mm}-01`, end: `${y}-${mm}-${String(last).padStart(2, "0")}` };
}
