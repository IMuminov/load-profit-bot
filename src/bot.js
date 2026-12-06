import { DEFAULT_SETTINGS, calcWeek } from "./calc.js";
import { parseLoad } from "./parse.js";

// Reply-keyboard buttons (always shown under the text box).
export const BTN = { week: "📊 Week", profit: "💰 Profit", gpm: "🛣 Gross per mile", costs: "🧾 Costs" };
export const KEYBOARD = {
  keyboard: [[BTN.week, BTN.profit], [BTN.gpm, BTN.costs]],
  resize_keyboard: true,
  is_persistent: true,
  input_field_placeholder: "Forward a load…",
};

// State: every calendar week is kept separately, keyed by its Monday (YYYY-MM-DD).
// settings.paid = security deposit already paid before these weeks.
export const freshWeek = (start) => ({ start, loads: [], days: 7, depositOn: true });
export function newState() {
  return { settings: structuredClone(DEFAULT_SETTINGS), weeks: {}, lastWeek: null, lastLoad: null, pending: null, lastZip: null, trash: [], seen: [], undo: null, pendingRates: {} };
}
export function normalize(s) {
  s = s || newState();
  s.settings = Object.assign(structuredClone(DEFAULT_SETTINGS), s.settings || {});
  s.weeks ||= {};
  // Older format: one current week (+ prev) -> weeks map.
  for (const w of [s.prev?.week, s.week]) if (w && w.start && !s.weeks[w.start]) s.weeks[w.start] = w;
  delete s.week; delete s.prev; delete s.history;
  s.trash ||= [];
  s.seen ||= [];
  if (s.lastWeek === undefined) s.lastWeek = null;
  if (s.lastLoad === undefined) s.lastLoad = null;
  if (s.undo === undefined) s.undo = null;
  s.pendingRates ||= {};
  return s;
}

const $ = (v) => (v < 0 ? "-" : "") + "$" + Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const mi = (v) => Math.round(v).toLocaleString("en-US");
const perMi = (v) => (v == null ? "–" : $(v));

// ---- calendar weeks (Monday–Sunday)
const WD = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
function localDay(now, tz) {
  const opt = { year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" };
  let p;
  try { p = new Intl.DateTimeFormat("en-US", { ...opt, timeZone: tz }).formatToParts(now); }
  catch { p = new Intl.DateTimeFormat("en-US", { ...opt, timeZone: "America/New_York" }).formatToParts(now); }
  const g = (t) => p.find((x) => x.type === t).value;
  return { y: +g("year"), m: +g("month"), d: +g("day"), wd: WD[g("weekday")] };
}
const iso = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
export function addDays(isoDate, n) {
  const t = new Date(isoDate + "T00:00:00Z").getTime() + n * 864e5;
  return new Date(t).toISOString().slice(0, 10);
}
export function mondayOf(isoDate) {
  const wd = (new Date(isoDate + "T00:00:00Z").getUTCDay() + 6) % 7;
  return addDays(isoDate, -wd);
}
export function weekStart(now, tz) {
  const { y, m, d } = localDay(now, tz);
  return mondayOf(iso(y, m, d));
}
const isMonday = (now, tz) => localDay(now, tz).wd === 0;
function weekLabel(start) {
  const f = (x) => new Date(x + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  return `${f(start)} – ${f(addDays(start, 6))}`;
}

// "12-06-2026 asap", "12/6/26 08:00" -> "2026-12-06" (US month-day order). Null if none.
export function parseDate(s, now) {
  const m = String(s || "").match(/\b(\d{1,2})[-/.](\d{1,2})(?:[-/.](\d{2,4}))?\b/);
  if (!m) return null;
  const mo = +m[1], d = +m[2];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  let y = m[3] ? +m[3] : now.getUTCFullYear();
  if (y < 100) y += 2000;
  return iso(y, mo, d);
}

// ---- per-week math. The deposit cap runs through the weeks in date order.
function getWeek(state, start) { return state.weeks[start] || freshWeek(start); }
function settingsFor(state, start) {
  const S = state.settings;
  let paid = S.paid;
  for (const k of Object.keys(state.weeks).sort()) {
    if (k >= start) break;
    paid += calcWeek({ ...S, paid }, state.weeks[k]).deposit;
  }
  return { ...S, paid };
}
const calcFor = (state, start) => calcWeek(settingsFor(state, start), getWeek(state, start));

// ---- views
function viewWeek(state, start, title) {
  const S = settingsFor(state, start), week = getWeek(state, start), c = calcWeek(S, week);
  const L = [`${title} (${weekLabel(start)})`, ""];
  week.loads.forEach((l, i) =>
    L.push(`${i + 1}. ${l.loadNo || "load"}  ${l.miles != null ? mi(l.miles) + " mi" : "miles ?"}  ${l.rate != null ? $(l.rate) : "rate ?"}`));
  if (!week.loads.length) L.push("No loads yet.");
  L.push("", `Gross ${$(c.gross)} · ${mi(c.miles)} mi · ${c.days}/7 days`,
    `Costs ${$(c.costs)}`, `NET ${$(c.net)}`, "",
    `Gross/mile ${perMi(c.grossPerMile)} · Cost/mile ${perMi(c.costPerMile)}`,
    `Net/day ${$(c.netPerDay)}`);
  return L.join("\n");
}
function viewProfit(state, start, title) {
  const c = calcFor(state, start);
  return [`${title} (${weekLabel(start)})`, "", `NET PROFIT ${$(c.net)}`, "",
    `Gross ${$(c.gross)}`, `Costs -${$(c.costs)}`,
    `Net/day ${$(c.netPerDay)} (${c.days} days)`,
    `Net/mile ${c.miles > 0 ? $(c.net / c.miles) : "–"}`].join("\n");
}
function viewGpm(state, start, title) {
  const c = calcFor(state, start);
  return [`${title} (${weekLabel(start)})`, "", `GROSS PER MILE ${perMi(c.grossPerMile)}`, "",
    `Gross ${$(c.gross)} / ${mi(c.miles)} mi`,
    `Cost/mile ${perMi(c.costPerMile)}`,
    `Net/mile ${c.miles > 0 ? $(c.net / c.miles) : "–"}`,
    `Gross/day ${$(c.grossPerDay)}`].join("\n");
}
function viewCosts(state, start, title) {
  const S = settingsFor(state, start), week = getWeek(state, start), c = calcWeek(S, week);
  const pm = (v) => (c.miles > 0 ? `  (${$(v / c.miles)}/mi)` : "");
  return [`${title} (${weekLabel(start)})`, "", `TOTAL COSTS ${$(c.costs)}${pm(c.costs)}`, "",
    `Company ${S.share}%  ${$(c.share)}${pm(c.share)}`,
    `Truck ${$(S.rate)}/mi  ${$(c.truck)}${pm(c.truck)}`,
    `Fuel ${c.gallons.toFixed(1)} gal  ${$(c.fuel)}${pm(c.fuel)}`,
    `Deposit  ${$(c.deposit)}${week.depositOn ? "" : " (skipped)"}`,
    `Fixed${c.days < 7 ? " (" + c.days + "/7 prorated)" : ""}  ${$(c.fixed)}${pm(c.fixed)}`].join("\n");
}

// On Monday the buttons show last week (the new week has just started).
function pickWeek(state, now) {
  const cur = weekStart(now, state.settings.tz);
  if (isMonday(now, state.settings.tz)) {
    const n = getWeek(state, cur).loads.length;
    return { start: addDays(cur, -7), title: "Last week", foot: "\n\nToday is Monday: showing last week." + (n ? ` ${n} load(s) already added this week.` : "") };
  }
  return { start: cur, title: "This week", foot: "" };
}

function loadLine(l, start, cur) {
  return `✅ ${l.loadNo || "Load"}${l.broker ? " (" + l.broker + ")" : ""}  ${l.from || "?"} → ${l.to || "?"}\n` +
    `${l.miles != null ? mi(l.miles) + " mi" : "miles ?"} · ${l.rate != null ? $(l.rate) : "rate ?"}${l.miles && l.rate ? " · " + $(l.rate / l.miles) + "/mi" : ""}` +
    (start !== cur ? `\nFiled under week ${weekLabel(start)}` : "");
}
function weekBrief(state, start, cur) {
  const c = calcFor(state, start);
  return `${start === cur ? "This week" : "Week " + weekLabel(start)}: ${c.loads} load(s) · ${mi(c.miles)} mi · gross ${$(c.gross)} · net ${$(c.net)}`;
}

// Identity of a load: its load number; without one, pickup + delivery address and times.
const norm = (x) => String(x || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
export function loadKey(p) {
  if (p.loadNo) return "N:" + norm(p.loadNo);
  return "A:" + [p.pu.address, p.pu.when, p.del.address, p.del.when].map(norm).join("|");
}
function isSeen(state, key) {
  if (state.seen.includes(key)) return true;
  return Object.values(state.weeks).some((w) => w.loads.some((l) => l.key === key || (l.loadNo && "N:" + norm(l.loadNo) === key)));
}

function lastLoad(state) {
  const ll = state.lastLoad;
  if (!ll || !state.weeks[ll.start]) return null;
  const l = state.weeks[ll.start].loads.find((x) => x.key === ll.key);
  return l ? { l, start: ll.start } : null;
}
function nextAsk(state) {
  const f = lastLoad(state);
  if (!f) { state.pending = null; return ""; }
  if (f.l.miles == null) { state.pending = "miles"; return "Miles not found. Reply with the miles (just a number)."; }
  if (f.l.rate == null) { state.pending = "rate"; return "What is the rate for this load? Reply with the amount (just a number)."; }
  state.pending = null;
  return "";
}
function pruneWeeks(state) {
  const keys = Object.keys(state.weeks).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - 60))) delete state.weeks[k];
}

const HELP = `Forward a load message and I add it to the week of its pickup date, then reply with the rate as a plain number.

Buttons: Week, Profit, Gross per mile, Costs. On Mondays they show last week.
Weeks run Monday–Sunday.

/clearweek – remove every load from this week (/clearweek last = last week)
/undo – bring back what /clearweek removed
/remove N – remove load number N (as listed in 📊 Week)
/days N – days worked this week (1–7); /days last N for last week
/deposit on|off – deposit this week; /deposit last off for last week
/rate N, /miles N – fix the last load you added
/history – past weeks
/set mpg|fuel|share|rate|dep|cap|paid|home|tz|weekby VALUE
   (weekby: pickup or delivery – which date decides the week)
/fixed – list fixed costs; /fixed NAME AMOUNT [p]; /fixed remove NAME`;

// Returns { state, reply, keep, notices, cleanInput }.
//   keep: worth keeping in the chat (load confirmations, week summaries).
//   cleanInput: the user's own message can be deleted (button taps, commands, numbers).
// deps: { zipMiles(from,to), now: Date }
export async function handle(textIn, state, deps = {}) {
  state = normalize(state);
  const now = deps.now || new Date();
  const S = state.settings;
  const notices = [];
  const cur = weekStart(now, S.tz);

  // First message in a new week: post last week's summary once.
  if (state.lastWeek && state.lastWeek < cur && state.weeks[state.lastWeek]?.loads.length)
    notices.push(viewWeek(state, state.lastWeek, "Week closed"));
  state.lastWeek = cur;

  const text = textIn.trim();
  const out = (reply, keep = false, cleanInput = true) => ({ state, reply, keep, notices, cleanInput });
  const ensure = (start) => (state.weeks[start] ||= freshWeek(start));

  // Buttons
  const btn = { [BTN.week]: viewWeek, [BTN.profit]: viewProfit, [BTN.gpm]: viewGpm, [BTN.costs]: viewCosts }[text];
  if (btn) {
    const p = pickWeek(state, now);
    return out(btn(state, p.start, p.title) + p.foot);
  }

  // A rate confirmation PDF was read: { loadNo, rate }.
  if (deps.rateCon) {
    const { loadNo, rate } = deps.rateCon;
    const key = loadNo ? "N:" + norm(loadNo) : null;
    let found = null;
    if (key) for (const [start, w] of Object.entries(state.weeks)) {
      const l = w.loads.find((x) => x.key === key || (x.loadNo && "N:" + norm(x.loadNo) === key));
      if (l) found = { l, start };
    }
    if (!found && !key) { const f = lastLoad(state); if (f && f.l.rate == null) found = f; }
    if (!rate) {
      if (found) state.lastLoad = { start: found.start, key: found.l.key };
      const ask = found ? nextAsk(state) : "";
      return out(`I couldn't find the rate in that PDF${loadNo ? " (load " + loadNo + ")" : ""}.` + (ask ? "\n" + ask : " Forward the load message, then reply with the rate."));
    }
    if (found) {
      const was = found.l.rate;
      found.l.rate = rate;
      state.lastLoad = { start: found.start, key: found.l.key };
      const ask = nextAsk(state);
      const changed = was != null && was !== rate ? `\n(Rate changed from ${$(was)} to ${$(rate)} per the rate confirmation.)` : "";
      return out((ask ? `Rate ${$(rate)} from the PDF.\n${ask}` : loadLine(found.l, found.start, cur) + "\n" + weekBrief(state, found.start, cur)) + changed);
    }
    state.pendingRates[key] = rate;
    const ks = Object.keys(state.pendingRates);
    for (const k of ks.slice(0, Math.max(0, ks.length - 30))) delete state.pendingRates[k];
    return out(`Rate ${$(rate)} for load ${loadNo} saved from the PDF. Forward the load message and I'll add it.`);
  }

  if (text.startsWith("/")) {
    let [cmdRaw, ...args] = text.split(/\s+/);
    const cmd = cmdRaw.split("@")[0].toLowerCase();
    const useLast = args[0]?.toLowerCase() === "last";
    if (useLast) args = args.slice(1);
    const target = useLast ? addDays(cur, -7) : cur;
    const tname = useLast ? "last week" : "this week";
    const arg = args.join(" ");
    const n = parseFloat(args[0]);
    switch (cmd) {
      case "/start": case "/help": return out(HELP);
      case "/week": { const p = pickWeek(state, now); return out(viewWeek(state, p.start, p.title) + p.foot); }
      case "/thisweek": return out(viewWeek(state, cur, "This week"));
      case "/lastweek": return out(viewWeek(state, addDays(cur, -7), "Last week"));
      case "/days":
        if (!(n >= 1 && n <= 7)) return out("Use /days 1 … 7 (or /days last 3)");
        ensure(target).days = Math.round(n);
        return out(viewWeek(state, target, `Days worked ${Math.round(n)}/7 — ${tname}`));
      case "/deposit":
        if (!/^(on|off)$/i.test(arg)) return out("Use /deposit on or /deposit off (or /deposit last off)");
        ensure(target).depositOn = /on/i.test(arg);
        return out(viewWeek(state, target, `Deposit ${/on/i.test(arg) ? "on" : "off"} — ${tname}`));
      case "/rate": case "/miles": {
        const f = lastLoad(state);
        if (!f) return out("No load yet.");
        if (!(n >= 0)) return out(`Use ${cmd} 1234`);
        f.l[cmd.slice(1)] = n;
        const ask = nextAsk(state);
        return ask ? out(ask) : out(loadLine(f.l, f.start, cur) + "\n" + weekBrief(state, f.start, cur), true);
      }
      case "/remove": {
        const p = useLast ? { start: target } : pickWeek(state, now);
        const w = getWeek(state, p.start);
        if (!(n >= 1 && n <= w.loads.length)) return out("Use /remove N (number from 📊 Week)");
        const [r] = w.loads.splice(n - 1, 1);
        if (r.key) state.seen = state.seen.filter((k) => k !== r.key); // removed: may be added again
        state.pending = null;
        return out(`Removed ${r.loadNo || "load " + n}.\n` + weekBrief(state, p.start, cur), true);
      }
      case "/clearweek": {
        const w = state.weeks[target];
        if (!w || !w.loads.length) return out(`No loads in ${tname} to clear.`);
        state.undo = { start: target, week: structuredClone(w) };
        const keys = w.loads.map((l) => l.key).filter(Boolean);
        state.seen = state.seen.filter((k) => !keys.includes(k));
        const count = w.loads.length;
        w.loads = [];
        state.pending = null;
        return out(`Cleared ${count} load(s) from ${tname} (${weekLabel(target)}). Send /undo to bring them back.`, true);
      }
      case "/undo": {
        const u = state.undo;
        if (!u) return out("Nothing to undo.");
        state.weeks[u.start] = u.week;
        state.seen = [...state.seen, ...u.week.loads.map((l) => l.key).filter(Boolean)].slice(-300);
        state.undo = null;
        return out(`Restored ${u.week.loads.length} load(s) to week ${weekLabel(u.start)}.\n` + weekBrief(state, u.start, cur), true);
      }
      case "/set": {
        const k = args[0];
        const v = args[1];
        if (!k || v == null || !(k in DEFAULT_SETTINGS) || k === "fixed") return out("Use /set mpg|fuel|share|rate|dep|cap|paid|home|tz|weekby VALUE");
        if (k === "home") S.home = v;
        else if (k === "weekby") {
          if (!/^(pickup|delivery)$/i.test(v)) return out("Use /set weekby pickup or /set weekby delivery");
          S.weekby = v.toLowerCase();
        } else if (k === "tz") {
          try { new Intl.DateTimeFormat("en-US", { timeZone: v }); S.tz = v; } catch { return out("Unknown time zone. Example: America/Chicago"); }
        } else if (isNaN(parseFloat(v))) return out("Value must be a number");
        else S[k] = parseFloat(v);
        return out(`${k} = ${S[k]}` + (k === "paid" ? " (deposit paid before the weeks in this bot)" : ""));
      }
      case "/fixed": {
        if (!args.length) return out("Fixed costs (p = prorated by days)\n" + S.fixed.map((f) => `${f[0]}: ${$(f[1])}${f[2] ? " p" : ""}`).join("\n"));
        if (args[0].toLowerCase() === "remove") {
          const name = args.slice(1).join(" ").toLowerCase();
          const i = S.fixed.findIndex((f) => f[0].toLowerCase() === name);
          if (i < 0) return out("No cost with that name.");
          S.fixed.splice(i, 1);
          return out("Removed.");
        }
        const pr = /^p$/i.test(args.at(-1)) ? 1 : 0;
        const rest = pr ? args.slice(0, -1) : args;
        const amount = parseFloat(rest.at(-1));
        const name = rest.slice(0, -1).join(" ");
        if (!name || isNaN(amount)) return out("Use /fixed NAME AMOUNT [p]");
        const i = S.fixed.findIndex((f) => f[0].toLowerCase() === name.toLowerCase());
        if (i >= 0) S.fixed[i] = [S.fixed[i][0], amount, pr]; else S.fixed.push([name, amount, pr]);
        return out(`${name}: ${$(amount)}${pr ? " (prorated)" : ""}`);
      }
      case "/history": {
        const ks = Object.keys(state.weeks).filter((k) => state.weeks[k].loads.length).sort().slice(-10);
        if (!ks.length) return out("No weeks with loads yet.");
        return out(ks.map((k) => { const c = calcFor(state, k); return `${weekLabel(k)}: ${c.loads} loads, ${mi(c.miles)} mi, gross ${$(c.gross)}, net ${$(c.net)}`; }).join("\n"));
      }
      case "/newweek": return out("Weeks now follow the calendar (Monday–Sunday) by themselves. To empty a week, use /clearweek.");
      default: return out("Unknown command. /help");
    }
  }

  // A plain number answers whatever the bot last asked for.
  if (/^\$?\s*[\d,]+(\.\d+)?$/.test(text) && state.pending) {
    const f = lastLoad(state);
    if (f) {
      f.l[state.pending] = parseFloat(text.replace(/[$,\s]/g, ""));
      const ask = nextAsk(state);
      return ask ? out(ask) : out(loadLine(f.l, f.start, cur) + "\n" + weekBrief(state, f.start, cur), true);
    }
  }

  const p = parseLoad(text);
  if (!p) return out("I could not read that as a load. Forward the full load message, or tap a button below.");

  // Duplicate (same load number, or same stops and times): count it once, remove the repeat.
  const key = loadKey(p);
  if (isSeen(state, key)) return out(`Already counted: ${p.loadNo || (p.pu.zip || "?") + " → " + (p.del.zip || "?")}. Ignored the repeat.`);

  // Week of the load: its pickup (or delivery) date; today if the message has none.
  const puDate = parseDate(p.pu.when, now), delDate = parseDate(p.del.when, now);
  const date = S.weekby === "delivery" ? delDate || puDate : puDate || delDate;
  const start = date ? mondayOf(date) : cur;

  let miles = p.miles, note = "";
  if (miles == null && p.pu.zip && p.del.zip && deps.zipMiles) {
    try {
      const from = state.lastZip || S.home || null;
      const dh = from && from !== p.pu.zip ? await deps.zipMiles(from, p.pu.zip) : 0;
      const loaded = await deps.zipMiles(p.pu.zip, p.del.zip);
      miles = dh + loaded;
      note = `Miles estimated from zips: ${mi(dh)} deadhead + ${mi(loaded)} loaded.\n`;
    } catch (e) { note = "Route lookup failed.\n"; }
  }
  const savedRate = state.pendingRates[key] ?? null; // PDF arrived before the load text
  delete state.pendingRates[key];
  ensure(start).loads.push({ key, loadNo: p.loadNo, broker: p.broker, miles, rate: savedRate, from: p.pu.zip, to: p.del.zip, pu: p.pu.when, del: p.del.when, date });
  state.seen = [...state.seen, key].slice(-300);
  state.lastLoad = { start, key };
  if (p.del.zip) state.lastZip = p.del.zip;
  pruneWeeks(state);

  const headLine = `Load ${p.loadNo || ""}${p.broker ? " (" + p.broker + ")" : ""}\n${p.pu.zip || "?"} → ${p.del.zip || "?"}` +
    (miles != null ? ` · ${mi(miles)} mi${p.dh ? ` (deadhead ${mi(p.dh)})` : ""}` : "") +
    (start !== cur ? `\nGoes to week ${weekLabel(start)}${date ? "" : ""}` : "");
  const ask = nextAsk(state);
  if (!ask) { const f = lastLoad(state); return out(loadLine(f.l, f.start, cur) + "\n" + weekBrief(state, f.start, cur), true, false); }
  return out(`${headLine}\n${note}${ask}`, false, false);
}
