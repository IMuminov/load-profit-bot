// KV export -> D1 statements. Pure and repeatable: same export in, same rows out. Never invents loads or expenses.
import { calcWeek } from "../calc.js";
import { dateInTz, addDays, isIsoDate, parseLoadDate, DEFAULT_TZ } from "./dates.js";
import { toCents } from "./money.js";
import { normalize } from "./legacy-bot.js";
import { weekLedger } from "./aggregate.js";
import { LEDGER_DEFAULTS } from "./settings.js";

export const IMPORT_SOURCE = "kv-import";
const q = (sql, ...params) => ({ sql, params });

const loadStatus = (l) => (l.rate == null ? "rate_pending" : "booked");

export function planImport(rawState, { now = Date.now(), tz = DEFAULT_TZ, sourceHash = "" } = {}) {
  const st = normalize(structuredClone(rawState));
  const at = new Date(now).toISOString();
  const today = dateInTz(now, tz);
  const S = { ...LEDGER_DEFAULTS, ...st.settings, timezone: tz };
  const sql = [];

  // clear only what a previous import wrote (the caller has already refused if live writes exist)
  sql.push(
    q("DELETE FROM fuel_estimates WHERE load_id IN (SELECT id FROM loads WHERE source = ?)", IMPORT_SOURCE),
    q("DELETE FROM ledger_entries WHERE source = ? OR week_id IN (SELECT id FROM weeks WHERE provenance = ?)", IMPORT_SOURCE, IMPORT_SOURCE),
    q("DELETE FROM loads WHERE source = ?", IMPORT_SOURCE),
    q("DELETE FROM revisions WHERE source = ?", IMPORT_SOURCE),
    q("DELETE FROM weeks WHERE provenance = ?", IMPORT_SOURCE),
    q("DELETE FROM settings"),
  );
  const settingRows = { ...S };
  for (const [k, v] of Object.entries(settingRows)) sql.push(q("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)", k, JSON.stringify(v), at));

  // closed weeks: summaries stay summaries
  const legacy = [];
  st.history.forEach((h, i) => {
    const id = `wk:legacy:${String(i + 1).padStart(4, "0")}`;
    const end = isIsoDate(h.date) ? h.date : null;
    const row = { loads: h.loads || 0, miles: h.miles || 0, gross_cents: toCents(h.gross) ?? 0, net_cents: toCents(h.net) ?? 0, label: String(h.date) };
    legacy.push({ id, ...row });
    sql.push(
      q(`INSERT INTO weeks (id, kind, status, start_date, end_date, timezone, days, deposit_on, legacy_json, provenance, opened_at, closed_at)
         VALUES (?, 'legacy_summary', 'closed', NULL, ?, ?, 7, 0, ?, ?, ?, ?)`, id, end, tz, JSON.stringify(row), IMPORT_SOURCE, at, at),
      q("INSERT INTO revisions (entity, entity_id, revision, action, after_json, actor, source, at) VALUES ('week', ?, 1, 'import', ?, 'importer', ?, ?)", id, JSON.stringify(h), IMPORT_SOURCE, at),
    );
  });

  // the open week with its individual loads
  const lastClosed = [...st.history].reverse().find((h) => isIsoDate(h.date));
  const deliveryDates = st.week.loads.map((l) => parseLoadDate(l.del)).filter(Boolean).sort();
  const start = lastClosed ? addDays(lastClosed.date, 1) : deliveryDates[0] || today;
  const week = { id: "wk:kv-open", status: "open", days: st.week.days, deposit_on: st.week.depositOn ? 1 : 0, start_date: start };
  sql.push(
    q(`INSERT INTO weeks (id, kind, status, start_date, end_date, timezone, days, deposit_on, provenance, opened_at)
       VALUES (?, 'itemized', 'open', ?, NULL, ?, ?, ?, ?, ?)`, week.id, start, tz, week.days, week.deposit_on, IMPORT_SOURCE, at),
  );
  const loads = [], entries = [];
  const seen = new Set();
  st.week.loads.forEach((l, i) => {
    const ref = l.loadNo && !seen.has(l.loadNo) ? l.loadNo : null;
    if (ref) seen.add(ref);
    const id = `ld:kv:${String(i + 1).padStart(3, "0")}`;
    const del = parseLoadDate(l.del);
    const row = {
      id, week_id: week.id, seq: i + 1, load_ref: ref, rate_cents: toCents(l.rate), status: loadStatus(l),
      miles: l.miles ?? null, delivery_date: del,
    };
    loads.push(row);
    sql.push(
      q(`INSERT INTO loads (id, week_id, seq, broker, load_ref, pu_zip, pu_when, del_zip, del_when, delivery_date, rate_cents, status, miles, miles_source, source, source_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, week.id, i + 1, l.broker ?? null, ref, l.from ?? null, l.pu ?? null, l.to ?? null, l.del ?? null, del, row.rate_cents, row.status,
        row.miles, row.miles == null ? null : "legacy", IMPORT_SOURCE, l.loadNo ?? null, at, at),
      q("INSERT INTO revisions (entity, entity_id, revision, action, after_json, actor, source, at) VALUES ('load', ?, 1, 'import', ?, 'importer', ?, ?)", id, JSON.stringify(l), IMPORT_SOURCE, at),
    );
    if (row.rate_cents != null) {
      const e = {
        id: `ent:kv:${id}`, week_id: week.id, load_id: id, category: "freight_revenue", amount_cents: row.rate_cents,
        posting_date: del || start, description: `Freight ${ref || "load " + (i + 1)}`, status: "actual", supersedes_id: null,
        source: IMPORT_SOURCE, source_id: l.loadNo ?? null, voided_at: null,
      };
      entries.push(e);
      sql.push(q(`INSERT INTO ledger_entries (id, week_id, load_id, category, amount_cents, posting_date, description, status, source, source_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, e.id, week.id, id, e.category, e.amount_cents, e.posting_date, e.description, e.status, IMPORT_SOURCE, e.source_id, at, at));
    }
  });

  // the Telegram conversation: a bare number answers the LAST load in the legacy bot; pin it to that load's id
  const last = loads.at(-1);
  const pendingLoad = st.pending && last ? last.id : null;
  sql.push(
    q("DELETE FROM bot_state"),
    q("INSERT INTO bot_state (id, revision, current_week_id, pending_kind, pending_load_id, last_zip) VALUES (1, 0, ?, ?, ?, ?)",
      week.id, pendingLoad ? st.pending : null, pendingLoad, st.lastZip ?? null),
    q("INSERT INTO import_runs (source_hash, counts_json, at) VALUES (?, ?, ?)", sourceHash, "{}", at),
  );

  // reconcile the new ledger against the legacy math, in memory, before anything is written
  const legacyCalc = calcWeek(st.settings, st.week);
  const ledger = weekLedger(S, { ...week, deposit_on: week.deposit_on }, loads, entries, { weekDate: start, endDate: null });
  const sm = ledger.summary;
  const diff = (a, b) => Math.round(a - b);
  const reconciliation = {
    open_week: {
      legacy_net_cents: toCents(legacyCalc.net), ledger_net_cents: sm.net_cents, net_diff_cents: diff(toCents(legacyCalc.net), sm.net_cents),
      legacy_gross_cents: toCents(legacyCalc.gross), ledger_gross_cents: sm.revenue_cents,
    },
    closed_weeks: {
      count: legacy.length, legacy_gross_cents: legacy.reduce((a, w) => a + w.gross_cents, 0),
      legacy_net_cents: legacy.reduce((a, w) => a + w.net_cents, 0),
    },
    tolerance_cents: Math.max(5, loads.length * 5),
  };
  const counts = {
    settings: Object.keys(settingRows).length, legacy_weeks: legacy.length, open_weeks: 1, loads: loads.length,
    rate_pending_loads: loads.filter((l) => l.status === "rate_pending").length, entries: entries.length,
    pending_context: pendingLoad ? st.pending : null,
  };
  sql[sql.length - 1] = q("INSERT INTO import_runs (source_hash, counts_json, at) VALUES (?, ?, ?)", sourceHash, JSON.stringify({ counts, reconciliation }), at);
  return { sql, counts, reconciliation };
}

/** Refuse to re-import over live writes made after cutover. `db` is a D1-like binding. */
export async function assertSafeToImport(db) {
  const live = await db.prepare(
    `SELECT (SELECT COUNT(*) FROM processed_updates) AS updates,
            (SELECT COUNT(*) FROM loads WHERE source <> ?) AS loads,
            (SELECT COUNT(*) FROM ledger_entries WHERE source <> ? AND source NOT LIKE 'system:%') AS entries,
            (SELECT revision FROM bot_state WHERE id = 1) AS rev`).bind(IMPORT_SOURCE, IMPORT_SOURCE).first();
  if (live && (live.updates > 0 || live.loads > 0 || live.entries > 0 || live.rev > 0)) {
    throw new Error(`D1 already has live writes (${JSON.stringify(live)}). Refusing to re-import; export D1 first (docs/CUTOVER.md).`);
  }
}

const lit = (v) => (v == null ? "NULL" : typeof v === "number" ? String(v) : "'" + String(v).replace(/'/g, "''") + "'");
/** Statements as a plain SQL script for `wrangler d1 execute --file` (wrapped atomically by D1). */
export const renderSql = (stmts) =>
  stmts.map((s) => { let i = 0; return s.sql.replace(/\?/g, () => lit(s.params[i++])) + ";"; }).join("\n") + "\n";
