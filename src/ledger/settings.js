import { DEFAULT_SETTINGS } from "../calc.js";

export const LEDGER_DEFAULTS = { ...structuredClone(DEFAULT_SETTINGS), mpg: 7.75, timezone: "America/New_York" };
export const NUMERIC_KEYS = ["mpg", "fuel", "share", "rate", "dep", "cap", "paid"];

/** D1 rows [{key,value}] -> settings object (JSON-encoded values). Missing keys fall back to defaults. */
export function settingsFromRows(rows) {
  const s = structuredClone(LEDGER_DEFAULTS);
  for (const r of rows) {
    try { s[r.key] = JSON.parse(r.value); } catch { /* ignore a corrupt row, keep the default */ }
  }
  return s;
}
