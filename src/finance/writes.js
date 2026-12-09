// Auditable writes for the Finance API. Every change records a revisions row; stale edits get 409.
import { ApiError, str } from "./http.js";
import { checkDate } from "./queries.js";
import { dateInTz } from "../ledger/dates.js";

export const CREATE_CATEGORIES = ["fuel", "toll", "other_expense", "fixed", "deposit", "adjustment"];
const MAX_CENTS = 100_000_000_00;
const STATUSES = ["estimated", "actual"];
const one = async (db, sql, ...p) => (await db.prepare(sql).bind(...p).all()).results[0] ?? null;
const rev = (db, entity, id, revision, action, before, after, actor, at) =>
  db.prepare("INSERT INTO revisions (entity, entity_id, revision, action, before_json, after_json, actor, source, at) VALUES (?, ?, ?, ?, ?, ?, ?, 'finance-api', ?)")
    .bind(entity, id, revision, action, before == null ? null : JSON.stringify(before), after == null ? null : JSON.stringify(after), actor, at);

const cents = (v, name) => {
  if (!Number.isInteger(v) || v === 0 || Math.abs(v) > MAX_CENTS) throw new ApiError(400, "bad_request", `${name} must be a non-zero integer number of cents`);
  return v;
};
const expectRev = (v) => {
  if (!Number.isInteger(v) || v < 1) throw new ApiError(400, "bad_request", "expected_revision is required");
  return v;
};
const conflict = (current) => new ApiError(409, "conflict", "This record changed since you opened it. Reload and try again.", { current });

export async function createExpense(db, body, actor, now, S) {
  const category = body.category;
  if (!CREATE_CATEGORIES.includes(category)) throw new ApiError(400, "bad_request", `category must be one of ${CREATE_CATEGORIES.join(", ")}`);
  const amount = cents(body.amount_cents, "amount_cents");
  const status = body.status ?? "actual";
  if (!STATUSES.includes(status)) throw new ApiError(400, "bad_request", "status must be estimated or actual");
  const date = body.posting_date ? checkDate(body.posting_date, "posting_date") : dateInTz(now, S.timezone);
  const description = str(body.description, 200, "description");
  const key = str(body.idempotency_key, 80, "idempotency_key");
  if (key) {
    const dup = await one(db, "SELECT * FROM ledger_entries WHERE source = 'manual' AND source_id = ?", key);
    if (dup) return { entry: { ...dup }, duplicate: true };
  }
  let weekId = null, loadId = null;
  if (body.load_id) {
    const l = await one(db, "SELECT id, week_id, status FROM loads WHERE id = ?", String(body.load_id));
    if (!l || l.status === "void") throw new ApiError(404, "not_found", "Load not found");
    loadId = l.id; weekId = l.week_id;
  } else if (body.week_id) {
    const w = await one(db, "SELECT id FROM weeks WHERE id = ? AND kind = 'itemized'", String(body.week_id));
    if (!w) throw new ApiError(404, "not_found", "Week not found");
    weekId = w.id;
  } else {
    const w = (await one(db, "SELECT id FROM weeks WHERE kind = 'itemized' AND start_date <= ? AND (end_date IS NULL OR end_date >= ?) ORDER BY start_date DESC LIMIT 1", date, date))
      || (await one(db, "SELECT id FROM weeks WHERE status = 'open' AND kind = 'itemized'"));
    if (!w) throw new ApiError(422, "no_week", "No week to attach this expense to");
    weekId = w.id;
  }
  let supersedes = null;
  if (body.supersedes_id) {
    const t = await one(db, "SELECT * FROM ledger_entries WHERE id = ?", String(body.supersedes_id));
    if (!t || t.voided_at || t.week_id !== weekId || t.category !== category || t.status !== "estimated") throw new ApiError(422, "bad_supersedes", "Can only replace an open estimate of the same category in the same week");
    supersedes = t.id;
  }
  const id = `ent:${crypto.randomUUID()}`;
  const at = new Date(now).toISOString();
  const row = { id, week_id: weekId, load_id: loadId, category, amount_cents: amount, posting_date: date, description, status, supersedes_id: supersedes, source: "manual", source_id: key, revision: 1 };
  await db.batch([
    db.prepare(`INSERT INTO ledger_entries (id, week_id, load_id, category, amount_cents, posting_date, description, status, supersedes_id, source, source_id, created_at, updated_at, revision)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?, 1)`).bind(id, weekId, loadId, category, amount, date, description, status, supersedes, key, at, at),
    rev(db, "entry", id, 1, "create", null, row, actor, at),
  ]);
  return { entry: row, duplicate: false };
}

async function editEntry(db, id, body, actor, now, action, fields) {
  const e = await one(db, "SELECT * FROM ledger_entries WHERE id = ?", id);
  if (!e) throw new ApiError(404, "not_found", "Entry not found");
  if (e.category === "freight_revenue") throw new ApiError(422, "not_editable", "Freight revenue is changed by replying with a rate in Telegram");
  const expected = expectRev(body.expected_revision);
  if (e.revision !== expected) throw conflict({ ...e });
  if (e.voided_at && action !== "void") throw new ApiError(422, "voided", "This entry is voided");
  const at = new Date(now).toISOString();
  const token = crypto.randomUUID();
  const sets = [...Object.keys(fields).map((k) => `${k} = ?`), "updated_at = ?", "revision = revision + 1", "write_token = ?"].join(", ");
  const after = { ...e, ...fields };
  const res = await db.batch([
    db.prepare(`UPDATE ledger_entries SET ${sets} WHERE id = ? AND revision = ?`).bind(...Object.values(fields), at, token, id, expected),
    db.prepare("INSERT INTO revisions (entity, entity_id, revision, action, before_json, after_json, actor, source, at) SELECT ?, ?, ?, ?, ?, ?, ?, 'finance-api', ? WHERE EXISTS (SELECT 1 FROM ledger_entries WHERE id = ? AND write_token = ?)")
      .bind("entry", id, expected + 1, action, JSON.stringify(e), JSON.stringify(after), actor, at, id, token),
  ]);
  if (res[0].meta.changes !== 1) throw conflict(await one(db, "SELECT * FROM ledger_entries WHERE id = ?", id));
  return { ...(await one(db, "SELECT * FROM ledger_entries WHERE id = ?", id)) };
}

export async function patchEntry(db, id, body, actor, now) {
  const f = {};
  if (body.amount_cents !== undefined) f.amount_cents = cents(body.amount_cents, "amount_cents");
  if (body.posting_date !== undefined) f.posting_date = checkDate(body.posting_date, "posting_date");
  if (body.description !== undefined) f.description = str(body.description, 200, "description");
  if (body.status !== undefined) { if (!STATUSES.includes(body.status)) throw new ApiError(400, "bad_request", "status must be estimated or actual"); f.status = body.status; }
  if (!Object.keys(f).length) throw new ApiError(400, "bad_request", "Nothing to change");
  return editEntry(db, id, body, actor, now, "edit", f);
}
export const voidEntry = (db, id, body, actor, now) => editEntry(db, id, body, actor, now, "void", { voided_at: new Date(now).toISOString() });

const num = (v, name, min, max) => {
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) throw new ApiError(400, "bad_request", `${name} must be a number from ${min} to ${max}`);
  return v;
};

/** Save a route-based fuel estimate. The estimate (inputs and outputs) is stored verbatim; later price or model changes never rewrite it. */
export async function saveFuelEstimate(db, loadId, body, actor, now, S) {
  const load = await one(db, "SELECT * FROM loads WHERE id = ? AND status <> 'void'", loadId);
  if (!load) throw new ApiError(404, "not_found", "Load not found");
  const expected = expectRev(body.expected_revision);
  if (load.revision !== expected) throw conflict({ revision: load.revision });
  const gallons = num(body.gallons, "gallons", 0.01, 5000);
  const priceMilli = body.price_milli == null ? null : num(body.price_milli, "price_milli", 500, 20000);
  if (priceMilli != null && !Number.isInteger(priceMilli)) throw new ApiError(400, "bad_request", "price_milli must be an integer (thousandths of a dollar per gallon)");
  const priceSource = priceMilli == null ? null : str(body.price_source, 80, "price_source", { required: true });
  const priceDate = priceMilli == null ? null : checkDate(body.price_date, "price_date");
  const model = str(body.model_version, 40, "model_version", { required: true });
  if (typeof body.scenario !== "object" || body.scenario === null) throw new ApiError(400, "bad_request", "scenario (the inputs used) is required");
  const scenarioJson = JSON.stringify(body.scenario);
  if (scenarioJson.length > 8000) throw new ApiError(413, "too_large", "scenario too large");
  const quality = str(body.terrain_quality, 40, "terrain_quality");
  const routeRef = str(body.route_ref, 200, "route_ref");
  const loaded = body.loaded_miles == null ? null : num(body.loaded_miles, "loaded_miles", 0, 10000);
  const dead = body.deadhead_miles == null ? null : num(body.deadhead_miles, "deadhead_miles", 0, 10000);
  const cost = priceMilli == null ? null : Math.round((gallons * priceMilli) / 10);

  const live = await one(db, `SELECT * FROM ledger_entries WHERE load_id = ? AND category = 'fuel' AND voided_at IS NULL
    AND id NOT IN (SELECT supersedes_id FROM ledger_entries WHERE supersedes_id IS NOT NULL AND voided_at IS NULL)`, loadId);
  if (live && live.status === "actual") throw new ApiError(422, "actual_exists", "Actual fuel is already recorded for this load; an estimate will not replace it");
  const at = new Date(now).toISOString();
  const token = crypto.randomUUID();
  const estId = `fe:${crypto.randomUUID()}`;
  const entryId = cost == null ? null : `ent:${crypto.randomUUID()}`;
  const G = "EXISTS (SELECT 1 FROM loads WHERE id = ? AND write_token = ?)";
  const stmts = [
    db.prepare("UPDATE loads SET revision = revision + 1, write_token = ?, updated_at = ? WHERE id = ? AND revision = ?").bind(token, at, loadId, expected),
    db.prepare(`INSERT INTO fuel_estimates (id, load_id, entry_id, route_ref, gallons, price_milli, price_source, price_date, cost_cents, model_version, scenario_json, terrain_quality, approximate, loaded_miles, deadhead_miles, created_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${G}`)
      .bind(estId, loadId, entryId, routeRef, gallons, priceMilli, priceSource, priceDate, cost, model, scenarioJson, quality, body.approximate ? 1 : 0, loaded, dead, at, loadId, token),
  ];
  if (cost != null) {
    stmts.push(db.prepare(`INSERT INTO ledger_entries (id, week_id, load_id, category, amount_cents, posting_date, description, status, supersedes_id, source, source_id, created_at, updated_at, revision)
      SELECT ?, ?, ?, 'fuel', ?, ?, ?, 'estimated', ?, 'route_estimate', ?, ?, ?, 1 WHERE ${G}`)
      .bind(entryId, load.week_id, loadId, cost, load.delivery_date || dateInTz(now, S.timezone), `Route estimate ${gallons.toFixed(1)} gal${body.approximate ? " (approximate)" : ""}`, live ? live.id : null, estId, at, at, loadId, token));
  }
  stmts.push(db.prepare(`INSERT INTO revisions (entity, entity_id, revision, action, after_json, actor, source, at)
    SELECT 'load', ?, ?, 'fuel_estimate', ?, ?, 'finance-api', ? WHERE ${G}`)
    .bind(loadId, expected + 1, JSON.stringify({ estimate_id: estId, gallons, cost_cents: cost, model_version: model, replaced_entry: live ? live.id : null }), actor, at, loadId, token));
  const res = await db.batch(stmts);
  if (res[0].meta.changes !== 1) throw conflict({ revision: (await one(db, "SELECT revision FROM loads WHERE id = ?", loadId)).revision });
  return { estimate_id: estId, entry_id: entryId, cost_cents: cost, cost_pending: cost == null, replaced_entry_id: live ? live.id : null, load_revision: expected + 1 };
}
