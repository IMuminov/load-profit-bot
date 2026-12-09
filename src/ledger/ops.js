// Telegram mutations as data. project() computes the state after the ops (for the reply);
// toStatements() makes the guarded SQL. Both must agree: tests reload from D1 and compare.
import { addDays } from "./dates.js";

// Guard = "my bump succeeded": only a bump that matched the revision we read can set this attempt's unique token.
const GUARD = "EXISTS (SELECT 1 FROM bot_state WHERE id = 1 AND last_token = ?)";

export function project(ctx, ops) {
  const c = structuredClone(ctx);
  const byId = (id) => c.loads.find((l) => l.id === id);
  for (const op of ops) {
    switch (op.t) {
      case "addLoad": c.loads.push({ ...op.load }); break;
      case "setMiles": { const l = byId(op.id); l.miles = op.miles; l.miles_source = "telegram"; break; }
      case "setRate": {
        const l = byId(op.id);
        l.rate_cents = op.rate_cents; l.status = "booked";
        const e = c.entries.find((x) => x.id === op.entry.id);
        if (e) Object.assign(e, { amount_cents: op.entry.amount_cents }); else c.entries.push({ ...op.entry });
        break;
      }
      case "removeLoad":
        c.loads = c.loads.filter((l) => l.id !== op.id);
        c.entries.forEach((e) => { if (e.load_id === op.id) e.voided_at = "now"; });
        break;
      case "setWeek": Object.assign(c.week, op.fields); break;
      case "setSetting":
        out.push({ sql: `INSERT OR REPLACE INTO settings (key, value, updated_at) SELECT ?, ?, ? WHERE ${GUARD}`, params: [op.key, JSON.stringify(op.value), at, rev1] });
        break;
      case "setPending": c.bot.pending_kind = op.kind; c.bot.pending_load_id = op.load_id; break;
      case "setLastZip": c.bot.last_zip = op.zip; break;
      case "closeWeek": {
        c.entries.push(...op.entries);
        c.closed = { week: { ...c.week, status: "closed", end_date: op.endDate }, loads: c.loads, entries: c.entries };
        c.S.paid += op.paidDelta;
        c.week = { id: op.newWeekId, status: "open", days: 7, deposit_on: 1, start_date: addDays(op.endDate, 1), end_date: null };
        c.loads = []; c.entries = [];
        c.bot.pending_kind = null; c.bot.pending_load_id = null;
        break;
      }
      default: throw new Error("unknown op " + op.t);
    }
  }
  return c;
}

const cols = (row) => Object.keys(row);
const guardedInsert = (table, row, rev1) => ({
  sql: `INSERT INTO ${table} (${cols(row).join(", ")}) SELECT ${cols(row).map(() => "?").join(", ")} WHERE ${GUARD}`,
  params: [...Object.values(row), rev1],
});
const guarded = (sql, params, rev1) => ({ sql: `${sql} AND ${GUARD}`, params: [...params, rev1] });
const hist = (entity, id, rev, action, after, meta, rev1) =>
  guardedInsert("revisions", { entity, entity_id: id, revision: rev, action, after_json: JSON.stringify(after), actor: "telegram", source: meta.source, at: meta.at }, rev1);

export function toStatements(ops, ctx, meta) {
  const rev1 = meta.token; // (named rev1 for history)
  const at = meta.at;
  const out = [];
  // 1. bump the revision: changes=1 only if nobody else wrote since we read
  out.push({ sql: "UPDATE bot_state SET revision = revision + 1, last_token = ? WHERE id = 1 AND revision = ?", params: [meta.token, ctx.bot.revision] });
  // 2. dedup marker + the reply to replay; a duplicate update_id violates the primary key and rolls the batch back
  out.push(guardedInsert("processed_updates", { update_id: meta.updateId, chat_id: String(meta.chatId), reply_text: meta.reply, reply_sent: 0, created_at: at }, rev1));
  for (const op of ops) {
    switch (op.t) {
      case "addLoad": {
        const l = op.load;
        out.push(guardedInsert("loads", { ...l, source: "telegram", source_id: meta.updateId == null ? null : String(meta.updateId), created_at: at, updated_at: at, revision: 1 }, rev1));
        out.push(hist("load", l.id, 1, "create", l, meta, rev1));
        break;
      }
      case "setMiles": {
        const l = ctx.loads.find((x) => x.id === op.id);
        out.push(guarded("UPDATE loads SET miles = ?, miles_source = 'telegram', updated_at = ?, revision = revision + 1 WHERE id = ?", [op.miles, at, op.id], rev1));
        out.push(hist("load", op.id, l.revision + 1, "set_miles", { miles: op.miles, was: l.miles }, meta, rev1));
        break;
      }
      case "setRate": {
        const l = ctx.loads.find((x) => x.id === op.id);
        out.push(guarded("UPDATE loads SET rate_cents = ?, status = 'booked', updated_at = ?, revision = revision + 1 WHERE id = ?", [op.rate_cents, at, op.id], rev1));
        const e = ctx.entries.find((x) => x.id === op.entry.id);
        if (e) out.push(guarded("UPDATE ledger_entries SET amount_cents = ?, voided_at = NULL, updated_at = ?, revision = revision + 1 WHERE id = ?", [op.entry.amount_cents, at, e.id], rev1));
        else out.push(guardedInsert("ledger_entries", { ...op.entry, created_at: at, updated_at: at, revision: 1 }, rev1));
        out.push(hist("load", op.id, l.revision + 1, "set_rate", { rate_cents: op.rate_cents, was: l.rate_cents }, meta, rev1));
        break;
      }
      case "removeLoad": {
        const l = ctx.loads.find((x) => x.id === op.id);
        out.push(guarded("UPDATE loads SET status = 'void', updated_at = ?, revision = revision + 1 WHERE id = ?", [at, op.id], rev1));
        out.push(guarded("UPDATE ledger_entries SET voided_at = ?, updated_at = ?, revision = revision + 1 WHERE load_id = ? AND voided_at IS NULL", [at, at, op.id], rev1));
        out.push(hist("load", op.id, l.revision + 1, "void", { load_ref: l.load_ref }, meta, rev1));
        break;
      }
      case "setWeek": {
        const sets = Object.keys(op.fields).map((k) => `${k} = ?`).join(", ");
        out.push(guarded(`UPDATE weeks SET ${sets}, revision = revision + 1 WHERE id = ?`, [...Object.values(op.fields), ctx.week.id], rev1));
        out.push(hist("week", ctx.week.id, ctx.week.revision + 1, "edit", op.fields, meta, rev1));
        break;
      }
      case "setSetting":
        out.push(guardedInsert("settings", { key: op.key, value: JSON.stringify(op.value), updated_at: at }, rev1).sql.replace("INSERT INTO", "INSERT OR REPLACE INTO") && {
          sql: `INSERT OR REPLACE INTO settings (key, value, updated_at) SELECT ?, ?, ? WHERE ${GUARD}`,
          params: [op.key, JSON.stringify(op.value), at, rev1],
        });
        break;
      case "setPending":
        out.push(guarded("UPDATE bot_state SET pending_kind = ?, pending_load_id = ? WHERE id = 1", [op.kind, op.load_id], rev1));
        break;
      case "setLastZip":
        out.push(guarded("UPDATE bot_state SET last_zip = ? WHERE id = 1", [op.zip], rev1));
        break;
      case "closeWeek": {
        for (const e of op.entries) out.push(guardedInsert("ledger_entries", { ...stripDerived(e), created_at: at, updated_at: at, revision: 1 }, rev1));
        out.push(guarded("UPDATE weeks SET status = 'closed', end_date = ?, closed_at = ?, settings_json = ?, revision = revision + 1 WHERE id = ?",
          [op.endDate, at, JSON.stringify(ctx.S), ctx.week.id], rev1));
        out.push(guardedInsert("weeks", { id: op.newWeekId, kind: "itemized", status: "open", start_date: addDays(op.endDate, 1), end_date: null, timezone: ctx.S.timezone, days: 7, deposit_on: 1, provenance: "telegram", opened_at: at, revision: 1 }, rev1));
        if (op.paidDelta) out.push({ sql: `INSERT OR REPLACE INTO settings (key, value, updated_at) SELECT 'paid', ?, ? WHERE ${GUARD}`, params: [JSON.stringify(ctx.S.paid + op.paidDelta), at, rev1] });
        out.push(guarded("UPDATE bot_state SET current_week_id = ?, pending_kind = NULL, pending_load_id = NULL WHERE id = 1", [op.newWeekId], rev1));
        out.push(hist("week", ctx.week.id, ctx.week.revision + 1, "close", { end_date: op.endDate, entries: op.entries.length }, meta, rev1));
        break;
      }
      default: throw new Error("unknown op " + op.t);
    }
  }
  return out;
}

function stripDerived(e) {
  const { derived, counted, why, ...row } = e; // eslint-disable-line no-unused-vars
  return row;
}
