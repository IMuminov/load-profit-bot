// The ONE place accounting rules live. Used by Telegram replies, the Finance API and CSV export.
// Pure functions; money is integer cents. Matches calcWeek (src/calc.js) up to cent rounding.
import { toCents } from "./money.js";

export const REVENUE_CATS = ["freight_revenue", "adjustment"];
export const EXPENSE_CATS = ["fuel", "toll", "company_fee", "truck_mileage", "fixed", "other_expense"];
export const DEPOSIT_CATS = ["deposit"];
export const CATEGORIES = [...REVENUE_CATS, ...EXPENSE_CATS, ...DEPOSIT_CATS];

/** Entries a week would carry from its cost settings. Open weeks derive them live; closing materializes them. */
export function deriveEntries(S, week, loads, stored, ctx) {
  const out = [];
  const live = loads.filter((l) => l.status !== "void");
  const mk = (id, cat, amount, date, desc, loadId, source) => ({
    id: `sys:${week.id}:${id}`, week_id: week.id, load_id: loadId || null, category: cat, amount_cents: amount,
    posting_date: date, description: desc, status: "estimated", supersedes_id: null, source, source_id: null, voided_at: null, derived: true,
  });
  const fuelStored = new Set(stored.filter((e) => e.category === "fuel" && e.load_id && !e.voided_at).map((e) => e.load_id));
  // company share per load (week-level adjustments form their own group), so a load's net contribution is explainable
  const groups = new Map();
  for (const e of stored) if (!e.voided_at && REVENUE_CATS.includes(e.category)) groups.set(e.load_id || "", (groups.get(e.load_id || "") || 0) + e.amount_cents);
  const weekDate = ctx.weekDate;
  for (const l of live) {
    const date = l.delivery_date || weekDate;
    const miles = l.miles || 0;
    if (miles > 0 && S.rate > 0) out.push(mk(`truck:${l.id}`, "truck_mileage", toCents(miles * S.rate), date, `Truck ${S.rate}/mi × ${Math.round(miles)} mi`, l.id, "system:settings"));
    if (miles > 0 && S.mpg > 0 && !fuelStored.has(l.id)) {
      out.push(mk(`fuel:${l.id}`, "fuel", toCents((miles / S.mpg) * S.fuel), date, `Fallback ${Math.round(miles)} mi ÷ ${S.mpg} mpg × $${S.fuel}/gal`, l.id, "fallback_mpg"));
    }
  }
  const dateOf = new Map(live.map((l) => [l.id, l.delivery_date || weekDate]));
  for (const [loadId, gross] of groups) {
    if (gross && S.share) out.push(mk(`share:${loadId || "week"}`, "company_fee", Math.round((gross * S.share) / 100), loadId ? dateOf.get(loadId) || weekDate : ctx.endDate || weekDate, `Company ${S.share}%`, loadId || null, "system:settings"));
  }
  if (week.deposit_on) {
    const left = Math.max(0, S.cap - S.paid);
    const dep = Math.min(S.dep, left);
    if (dep > 0) out.push(mk("deposit", "deposit", toCents(dep), ctx.endDate || weekDate, "Refundable deposit", null, "system:settings"));
  }
  for (const [name, amount, prorate] of S.fixed || []) {
    const c = toCents(amount * (prorate ? week.days / 7 : 1));
    if (c) out.push(mk(`fixed:${name}`, "fixed", c, ctx.endDate || weekDate, name, null, "system:settings"));
  }
  return out;
}

/** Marks which entries count. An entry is skipped when voided, superseded by a live entry, or (estimates) replaced by period fuel purchases. */
export function resolveCounted(entries) {
  const live = entries.filter((e) => !e.voided_at);
  const superseded = new Set(live.map((e) => e.supersedes_id).filter(Boolean));
  const periodFuel = live.some((e) => e.category === "fuel" && e.status === "actual" && !e.load_id);
  return entries.map((e) => {
    let counted = true, why = null;
    if (e.voided_at) { counted = false; why = "voided"; }
    else if (superseded.has(e.id)) { counted = false; why = "replaced by a later entry"; }
    else if (periodFuel && e.category === "fuel" && e.status === "estimated") { counted = false; why = "replaced by fuel purchases for the period"; }
    return { ...e, counted, why };
  });
}

const sum = (xs, f) => xs.reduce((a, e) => a + (f(e) ? e.amount_cents : 0), 0);

/** Totals for any set of entries (already resolved or raw). `loads` only feeds the pending counters. */
export function summarize(entriesIn, loads = []) {
  const entries = entriesIn.every((e) => "counted" in e) ? entriesIn : resolveCounted(entriesIn);
  const c = entries.filter((e) => e.counted);
  const byCategory = {};
  for (const e of c) byCategory[e.category] = (byCategory[e.category] || 0) + e.amount_cents;
  const revenue = sum(c, (e) => REVENUE_CATS.includes(e.category));
  const expenses = sum(c, (e) => EXPENSE_CATS.includes(e.category));
  const deposits = sum(c, (e) => DEPOSIT_CATS.includes(e.category));
  const open = loads.filter((l) => l.status !== "void");
  return {
    revenue_cents: revenue, expenses_cents: expenses, deposits_cents: deposits,
    net_cents: revenue - expenses - deposits, // "Net after deductions"
    by_category: byCategory,
    // operating expenses only: the refundable deposit is shown separately
    estimated_cents: sum(c, (e) => e.status === "estimated" && EXPENSE_CATS.includes(e.category)),
    actual_cents: sum(c, (e) => e.status === "actual" && EXPENSE_CATS.includes(e.category)),
    loads: open.length,
    rate_pending: open.filter((l) => l.rate_cents == null).length,
    miles: open.reduce((a, l) => a + (l.miles || 0), 0),
  };
}

/** Everything about one itemized week: counted-flagged entries plus totals. */
export function weekLedger(S, week, loads, stored, ctx) {
  const derived = week.status === "open" ? deriveEntries(S, week, loads, stored, ctx) : [];
  const entries = resolveCounted([...stored, ...derived]);
  return { entries, summary: summarize(entries, loads) };
}
