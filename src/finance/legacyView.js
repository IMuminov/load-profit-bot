// The bot's calendar-week state -> the shape the Elevation Profile Finance page reads
// (one open `week` + closed-week totals in `history`, docs/LIVE-DATA-FORMAT.md), so the page keeps
// working unchanged. Closed = every week before the current one; the current week and any later
// week (a load picked up next week) make up the open week. `weeks` is passed along as well.
import { calcWeek } from "../calc.js";
import { normalize, settingsFor, weekStart, addDays } from "../bot.js";

export function legacyView(raw, now = new Date()) {
  if (!raw) return null;
  const st = normalize(structuredClone(raw));
  const cur = weekStart(now, st.settings.tz);
  const keys = Object.keys(st.weeks).sort();
  const closed = keys.filter((k) => k < cur && st.weeks[k].loads.length).map((k) => {
    const c = calcWeek(settingsFor(st, k), st.weeks[k]);
    return { date: addDays(k, 6), loads: c.loads, miles: c.miles, gross: c.gross, net: c.net };
  });
  const history = [...st.history, ...closed].sort((a, b) => (String(a.date) < String(b.date) ? -1 : 1));
  const open = st.weeks[cur] || { days: 7, depositOn: true };
  const loads = keys.filter((k) => k >= cur).flatMap((k) => st.weeks[k].loads)
    .map(({ loadNo, broker, miles, rate, from, to, pu, del }) => ({ loadNo, broker, miles, rate, from, to, pu, del }));
  return {
    settings: { ...settingsFor(st, cur) }, // paid = deposit paid before the open week
    week: { days: open.days || 7, depositOn: open.depositOn !== false, loads },
    history,
    pending: st.pending,
    lastZip: st.lastZip,
    weeks: st.weeks,
  };
}
