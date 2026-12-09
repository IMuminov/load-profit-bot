// Read side of the Finance API. All aggregation goes through src/ledger/aggregate.js (same as Telegram).
import { weekLedger, summarize, REVENUE_CATS, EXPENSE_CATS, DEPOSIT_CATS } from "../ledger/aggregate.js";
import { addDays, isIsoDate, monthRange, dateInTz } from "../ledger/dates.js";
import { ApiError } from "./http.js";

const MAX_RANGE_DAYS = 400;
const rows = async (db, sql, ...p) => (await db.prepare(sql).bind(...p).all()).results.map((r) => ({ ...r }));

export function checkDate(v, name) {
  if (!isIsoDate(v)) throw new ApiError(400, "bad_request", `${name} must be YYYY-MM-DD`);
  return v;
}

export async function resolvePeriod(db, S, { kind, anchor, now }) {
  const today = dateInTz(now, S.timezone);
  const a = anchor ? checkDate(anchor, "anchor") : today;
  if (kind === "month") {
    const { start, end } = monthRange(a);
    return { kind, anchor: a, start, end, week_id: null, status: null, today, prev_anchor: addDays(start, -1), next_anchor: addDays(end, 1), timezone: S.timezone };
  }
  if (kind !== "week") throw new ApiError(400, "bad_request", "kind must be week or month");
  const w = (await rows(db, "SELECT * FROM weeks WHERE kind = 'itemized' AND start_date <= ? AND (end_date IS NULL OR end_date >= ?) ORDER BY start_date DESC LIMIT 1", a, a))[0];
  const ref = w ? w.start_date : a;
  const prev = (await rows(db, "SELECT end_date, start_date FROM weeks WHERE kind = 'itemized' AND start_date < ? ORDER BY start_date DESC LIMIT 1", ref))[0];
  const next = (await rows(db, "SELECT start_date FROM weeks WHERE kind = 'itemized' AND start_date > ? ORDER BY start_date LIMIT 1", ref))[0];
  return {
    kind, anchor: a, week_id: w ? w.id : null, status: w ? w.status : null, start: w ? w.start_date : a,
    end: w ? w.end_date || null : a, today, timezone: S.timezone,
    prev_anchor: prev ? prev.end_date || prev.start_date : null, next_anchor: next ? next.start_date : null,
  };
}

/** Loads and resolved entries for one week row. Open weeks include derived (estimated) entries. */
async function weekData(db, S, week, today) {
  const loads = await rows(db, "SELECT * FROM loads WHERE week_id = ? AND status <> 'void' ORDER BY seq", week.id);
  const stored = await rows(db, "SELECT * FROM ledger_entries WHERE week_id = ?", week.id);
  const { entries } = weekLedger(S, week, loads, stored, { weekDate: week.start_date || today, endDate: week.end_date });
  return { loads, entries };
}

/** Everything inside a period: counted-flagged entries (by posting date), loads (by delivery date), legacy weeks. */
export async function gather(db, S, period, now) {
  const today = dateInTz(now, S.timezone);
  let weeks;
  if (period.kind === "week") {
    weeks = period.week_id ? await rows(db, "SELECT * FROM weeks WHERE id = ?", period.week_id) : [];
  } else {
    const { start, end } = period;
    weeks = await rows(db, `SELECT * FROM weeks WHERE kind = 'itemized' AND (status = 'open' OR id IN (
      SELECT week_id FROM ledger_entries WHERE posting_date BETWEEN ? AND ?
      UNION SELECT week_id FROM loads WHERE delivery_date BETWEEN ? AND ?)) ORDER BY start_date`, start, end, start, end);
  }
  const inRange = (d) => period.kind === "week" || (d >= period.start && d <= period.end);
  const loads = [], entries = [];
  for (const w of weeks) {
    const d = await weekData(db, S, w, today);
    const loadById = new Map(d.loads.map((l) => [l.id, l]));
    for (const l of d.loads) if (inRange(l.delivery_date || w.start_date || today)) loads.push({ ...l, week: { id: w.id, start_date: w.start_date, end_date: w.end_date, status: w.status } });
    for (const e of d.entries) {
      if (!inRange(e.posting_date)) continue;
      const l = e.load_id ? loadById.get(e.load_id) : null;
      entries.push({ ...e, load_ref: l ? l.load_ref : null, broker: l ? l.broker : null, week_start: w.start_date, week_end: w.end_date, week_status: w.status });
    }
  }
  const legacy = period.kind === "month"
    ? (await rows(db, "SELECT id, end_date, legacy_json FROM weeks WHERE kind = 'legacy_summary' AND end_date BETWEEN ? AND ? ORDER BY end_date", period.start, period.end))
        .map((w) => ({ id: w.id, end_date: w.end_date, ...JSON.parse(w.legacy_json) }))
    : [];
  return { loads, entries, legacy };
}

export async function periodSummary(db, S, period, now) {
  const g = await gather(db, S, period, now);
  const s = summarize(g.entries, g.loads);
  return { period, totals: s, by_category: s.by_category, legacy: { weeks: g.legacy, excluded_from_totals: true }, generated_at: new Date(now).toISOString() };
}

/** Per-load view: counted money linked to the load and its net contribution. */
export function decorateLoads(loads, entries) {
  return loads.map((l) => {
    const mine = entries.filter((e) => e.load_id === l.id && e.counted);
    const revenue = mine.filter((e) => REVENUE_CATS.includes(e.category)).reduce((a, e) => a + e.amount_cents, 0);
    const costs = mine.filter((e) => !REVENUE_CATS.includes(e.category)).reduce((a, e) => a + e.amount_cents, 0);
    const fuel = mine.find((e) => e.category === "fuel");
    const pending = [];
    if (l.rate_cents == null) pending.push("Rate pending");
    if (l.miles == null) pending.push("Miles missing");
    return {
      id: l.id, week_id: l.week_id, week: l.week, load_ref: l.load_ref, broker: l.broker, pu_zip: l.pu_zip, del_zip: l.del_zip,
      delivery_date: l.delivery_date, rate_cents: l.rate_cents, status: l.status, miles: l.miles, loaded_miles: l.loaded_miles,
      deadhead_miles: l.deadhead_miles, revision: l.revision,
      revenue_cents: revenue, costs_cents: costs, net_cents: revenue - costs, pending,
      fuel_basis: fuel ? (fuel.source === "route_estimate" ? "route" : fuel.status === "actual" ? "actual" : "mileage") : null,
    };
  });
}

export const GROUPS = { revenue: REVENUE_CATS, expenses: EXPENSE_CATS, deposits: DEPOSIT_CATS };
const like = (s) => String(s || "").toLowerCase();
export function filterEntries(entries, f) {
  const q = f.q ? like(f.q) : null;
  return entries.filter((e) =>
    (!f.category || e.category === f.category) && (!f.group || GROUPS[f.group].includes(e.category)) && (!f.status || e.status === f.status) &&
    (f.counted == null || e.counted === f.counted) &&
    (!q || [e.description, e.load_ref, e.broker, e.category].some((x) => like(x).includes(q))));
}
export const sortEntries = (xs) => [...xs].sort((a, b) => (a.posting_date < b.posting_date ? 1 : a.posting_date > b.posting_date ? -1 : a.id < b.id ? -1 : 1));

export function page(items, cursor, limit) {
  const off = cursor ? Number.parseInt(atob(cursor), 10) : 0;
  if (!Number.isInteger(off) || off < 0) throw new ApiError(400, "bad_request", "bad cursor");
  const slice = items.slice(off, off + limit);
  return { items: slice, next_cursor: off + limit < items.length ? btoa(String(off + limit)) : null, total: items.length };
}

export function rangePeriod(from, to) {
  checkDate(from, "from"); checkDate(to, "to");
  if (to < from || (Date.parse(to) - Date.parse(from)) / 86400000 > MAX_RANGE_DAYS) throw new ApiError(400, "bad_request", `from/to must be an ordered range of at most ${MAX_RANGE_DAYS} days`);
  return { kind: "range", start: from, end: to };
}

export async function loadDetail(db, S, id, now) {
  const load = (await rows(db, "SELECT * FROM loads WHERE id = ?", id))[0];
  if (!load) throw new ApiError(404, "not_found", "Load not found");
  const week = (await rows(db, "SELECT * FROM weeks WHERE id = ?", load.week_id))[0];
  const { loads, entries } = await weekData(db, S, week, dateInTz(now, S.timezone));
  const mine = entries.filter((e) => e.load_id === id);
  const [dec] = decorateLoads([{ ...load, week }], mine.length ? entries : []);
  const fuel = await rows(db, "SELECT * FROM fuel_estimates WHERE load_id = ? ORDER BY created_at DESC, id DESC LIMIT 20", id);
  const ids = mine.filter((e) => !e.derived).map((e) => e.id);
  const history = await rows(db, `SELECT * FROM revisions WHERE (entity = 'load' AND entity_id = ?) ${ids.length ? `OR (entity = 'entry' AND entity_id IN (${ids.map(() => "?").join(",")}))` : ""} ORDER BY id DESC LIMIT 100`, id, ...ids);
  return {
    load: { ...load, week: { id: week.id, start_date: week.start_date, end_date: week.end_date, status: week.status } },
    summary: dec, entries: mine, fuel_estimates: fuel.map((f) => ({ ...f, scenario: JSON.parse(f.scenario_json), scenario_json: undefined })),
    history: history.map((h) => ({ ...h, before: h.before_json && JSON.parse(h.before_json), after: h.after_json && JSON.parse(h.after_json), before_json: undefined, after_json: undefined })),
    week_loads: loads.length,
  };
}
