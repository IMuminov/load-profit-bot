import { settingsFromRows } from "./settings.js";
import { dateInTz } from "./dates.js";

/** Everything the Telegram planner needs about the open week, read from D1. */
export async function loadContext(db, now = Date.now()) {
  const bot = await db.prepare("SELECT * FROM bot_state WHERE id = 1").first();
  if (!bot) throw new Error("bot_state is not initialised: run the importer or migrations/0002_seed.sql");
  const S = settingsFromRows((await db.prepare("SELECT key, value FROM settings").all()).results);
  const week = await db.prepare("SELECT * FROM weeks WHERE id = ?").bind(bot.current_week_id).first();
  const loads = (await db.prepare("SELECT * FROM loads WHERE week_id = ? AND status <> 'void' ORDER BY seq").bind(week.id).all()).results;
  const entries = (await db.prepare("SELECT * FROM ledger_entries WHERE week_id = ?").bind(week.id).all()).results;
  return { bot, S, week, loads, entries, today: dateInTz(now, S.timezone), now };
}

export const lastInsertGuard = "EXISTS (SELECT 1 FROM bot_state WHERE id = 1 AND revision = ?)";

/** Fresh database with no import: default settings, one open week, empty conversation. Safe to call repeatedly. */
export async function ensureInitialized(db, now = Date.now()) {
  if (await db.prepare("SELECT 1 AS x FROM bot_state WHERE id = 1").first()) return;
  const { LEDGER_DEFAULTS } = await import("./settings.js");
  const at = new Date(now).toISOString();
  const today = dateInTz(now, LEDGER_DEFAULTS.timezone);
  await db.batch([
    ...Object.entries(LEDGER_DEFAULTS).map(([k, v]) => db.prepare("INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)").bind(k, JSON.stringify(v), at)),
    db.prepare("INSERT OR IGNORE INTO weeks (id, kind, status, start_date, timezone, days, deposit_on, provenance, opened_at) VALUES ('wk:init', 'itemized', 'open', ?, ?, 7, 1, 'telegram', ?)").bind(today, LEDGER_DEFAULTS.timezone, at),
    db.prepare("INSERT OR IGNORE INTO bot_state (id, revision, current_week_id) VALUES (1, 0, 'wk:init')"),
  ]);
}

/** /history text: closed weeks (legacy summaries and itemized), 10 per page, oldest first within a page. */
export async function historyText(db, { page, extraArgs }) {
  const { fmtUsd } = await import("./money.js");
  const { summarize } = await import("./aggregate.js");
  const total = (await db.prepare("SELECT COUNT(*) n FROM weeks WHERE status = 'closed'").first()).n;
  if (!total) return "No closed weeks yet.";
  const pageSize = 10, pages = Math.ceil(total / pageSize);
  if (extraArgs || !Number.isSafeInteger(page) || page < 1 || page > pages) return `Use /history with a page from 1 to ${pages}.`;
  const end = total - (page - 1) * pageSize;
  const weeks = (await db.prepare(
    "SELECT * FROM weeks WHERE status = 'closed' ORDER BY COALESCE(end_date, ''), id LIMIT ? OFFSET ?").bind(Math.min(pageSize, end), Math.max(0, end - pageSize)).all()).results;
  const lines = [];
  for (const w of weeks) {
    if (w.kind === "legacy_summary") {
      const l = JSON.parse(w.legacy_json);
      lines.push(`${l.label}: ${l.loads} loads, ${Math.round(l.miles).toLocaleString("en-US")} mi, gross ${fmtUsd(l.gross_cents)}, net ${fmtUsd(l.net_cents)}`);
    } else {
      const loads = (await db.prepare("SELECT * FROM loads WHERE week_id = ? AND status <> 'void'").bind(w.id).all()).results;
      const entries = (await db.prepare("SELECT * FROM ledger_entries WHERE week_id = ?").bind(w.id).all()).results;
      const s = summarize(entries, loads);
      lines.push(`${w.end_date}: ${s.loads} loads, ${Math.round(s.miles).toLocaleString("en-US")} mi, gross ${fmtUsd(s.revenue_cents)}, net ${fmtUsd(s.net_cents)}`);
    }
  }
  return `Week history · page ${page}/${pages}\n${lines.join("\n")}`;
}
