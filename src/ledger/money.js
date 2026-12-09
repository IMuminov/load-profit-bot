// Money is integer US cents everywhere inside the ledger.
export const toCents = (dollars) => (dollars == null || !Number.isFinite(Number(dollars)) ? null : Math.round(Number(dollars) * 100 + 1e-9));
export const fromCents = (c) => (c == null ? null : c / 100);
export const fmtUsd = (cents) => {
  const v = (cents || 0) / 100;
  return (v < 0 ? "-" : "") + "$" + Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};
