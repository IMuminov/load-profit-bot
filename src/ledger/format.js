import { fmtUsd } from "./money.js";
import { weekLedger } from "./aggregate.js";

export const mi = (v) => Math.round(v || 0).toLocaleString("en-US");

export function ledgerOf(ctx, endDate = ctx.week.end_date) {
  return weekLedger(ctx.S, ctx.week, ctx.loads, ctx.entries, { weekDate: ctx.week.start_date || ctx.today, endDate });
}

/** Telegram text for the open week. Same numbers as the Finance page (both read weekLedger). */
export function summaryText(ctx, title) {
  const { summary: s } = ledgerOf(ctx);
  const S = ctx.S, W = ctx.week;
  const lines = [title, ""];
  ctx.loads.forEach((l, i) =>
    lines.push(`${i + 1}. ${l.load_ref || "load"}  ${l.miles != null ? mi(l.miles) + " mi" : "miles ?"}  ${l.rate_cents != null ? fmtUsd(l.rate_cents) : "Rate pending"}`));
  const cat = (k) => s.by_category[k] || 0;
  const routeFuel = ledgerOf(ctx).entries.filter((e) => e.counted && e.category === "fuel" && e.source === "route_estimate").length;
  lines.push("",
    `Loads ${s.loads} · ${mi(s.miles)} mi · ${W.days}/7 days`,
    `Revenue ${fmtUsd(s.revenue_cents)}${s.rate_pending ? ` (${s.rate_pending} rate pending)` : ""}`,
    `- Company ${S.share}%  ${fmtUsd(cat("company_fee"))}`,
    `- Truck ${fmtUsd(Math.round(S.rate * 100))}/mi  ${fmtUsd(cat("truck_mileage"))}`,
    `- Fuel ${fmtUsd(cat("fuel"))}${routeFuel ? ` (${routeFuel} by route)` : " (estimate)"}`,
    ...(cat("toll") ? [`- Tolls ${fmtUsd(cat("toll"))}`] : []),
    `- Fixed${W.days < 7 ? " (prorated)" : ""}  ${fmtUsd(cat("fixed"))}`,
    ...(cat("other_expense") ? [`- Other ${fmtUsd(cat("other_expense"))}`] : []),
    `Expenses ${fmtUsd(s.expenses_cents)}`,
    `Deposit (refundable)  ${fmtUsd(s.deposits_cents)}${W.deposit_on ? "" : " (skipped)"}`, "",
    `Net after deductions ${fmtUsd(s.net_cents)}`,
    `Net/day ${fmtUsd(Math.round(s.net_cents / W.days))}`);
  return lines.join("\n");
}
