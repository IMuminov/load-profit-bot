import { DEFAULT_SETTINGS, calcWeek } from "./calc.js";
import { parseLoad } from "./parse.js";

// Reply-keyboard buttons (always shown under the text box).
export const BTN = { week: "📊 Week", profit: "💰 Profit", month: "🗓 Month", totals: "📈 Totals", settings: "⚙️ Settings" };
// Buttons from the earlier 4-button keyboard still work (they show Profit).
const OLD_BTNS = ["🛣 Gross per mile", "🧾 Costs"];
export const KEYBOARD = {
  keyboard: [[BTN.week, BTN.profit], [BTN.month, BTN.totals], [BTN.settings]],
  resize_keyboard: true,
  is_persistent: true,
  input_field_placeholder: "Forward a load…",
};

// State: every calendar week is kept separately, keyed by its Monday (YYYY-MM-DD).
// settings.paid = security deposit already paid before these weeks.
export const freshWeek = (start) => ({ start, loads: [], days: 7, depositOn: true });
export function newState() {
  return { settings: structuredClone(DEFAULT_SETTINGS), weeks: {}, lastWeek: null, lastLoad: null, pending: null, lastZip: null, trash: [], seen: [], undo: null, pendingRates: {}, pendingSet: null, kbMsg: null };
}
export function normalize(s) {
  s = s || newState();
  s.settings = Object.assign(structuredClone(DEFAULT_SETTINGS), s.settings || {});
  s.weeks ||= {};
  // Closed-week totals from the original load-profit-bot (one open week at a time). Only
  // totals were kept for those weeks; they stay, for /history and the Finance page.
  s.history = Array.isArray(s.history) ? s.history : [];
  // Older format: one current week (+ prev) -> weeks map.
  for (const w of [s.prev?.week, s.week]) if (w && w.start && !s.weeks[w.start]) s.weeks[w.start] = w;
  if (s.week && !s.week.start && Array.isArray(s.week.loads)) fileLegacyWeek(s);
  delete s.week; delete s.prev;
  s.trash ||= [];
  s.seen ||= [];
  if (s.lastWeek === undefined) s.lastWeek = null;
  if (s.lastLoad === undefined) s.lastLoad = null;
  if (s.undo === undefined) s.undo = null;
  s.pendingRates ||= {};
  if (s.pendingSet === undefined) s.pendingSet = null;
  if (s.kbMsg === undefined) s.kbMsg = null;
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
  if (!m[3]) {
    // No year given: the date nearest to today (a "01-02" load sent on Dec 31 is next year's).
    const t = Date.UTC(y, mo - 1, d) - now.getTime();
    if (t > 182 * 864e5) y--; else if (t < -182 * 864e5) y++;
  }
  return iso(y, mo, d);
}

// The original bot's open week had no dates of its own: file each load into the calendar
// week of its pickup (else delivery) date, or the week after the last closed one.
function fileLegacyWeek(s) {
  const legacy = s.week, now = new Date();
  const lastClosed = s.history.map((h) => h.date).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d))).sort().at(-1);
  const fallback = mondayOf(lastClosed ? addDays(lastClosed, 1) : now.toISOString().slice(0, 10));
  let last = null;
  legacy.loads.forEach((l, i) => {
    const date = parseDate(l.pu, now) || parseDate(l.del, now);
    const start = date ? mondayOf(date) : fallback;
    const w = (s.weeks[start] ||= { ...freshWeek(start), days: legacy.days || 7, depositOn: legacy.depositOn !== false });
    const key = l.loadNo ? "N:" + norm(l.loadNo) : `old:${i}`;
    w.loads.push({ ...l, key, date });
    s.seen = [...(s.seen || []), key];
    last = { start, key };
  });
  // A rate or miles the old bot was waiting for applies to its last load.
  if (last && s.pending) s.lastLoad = last;
}

// ---- per-week math. The deposit cap runs through the weeks in date order.
function getWeek(state, start) { return state.weeks[start] || freshWeek(start); }
export function settingsFor(state, start) {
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
// Totals only: what came in, what went out, what is left, per mile and per day.
function viewProfit(state, start, title) {
  const S = settingsFor(state, start), week = getWeek(state, start), c = calcWeek(S, week);
  const pm = (v) => (c.miles > 0 ? `  (${$(v / c.miles)}/mi)` : "");
  return [
    `${title} (${weekLabel(start)})`,
    `${c.loads} load(s) · ${mi(c.miles)} mi · ${c.days}/7 days`,
    "",
    `GROSS ${$(c.gross)}${pm(c.gross)}`,
    "",
    `Company ${S.share}%  -${$(c.share)}`,
    `Truck mileage  -${$(c.truck)}`,
    `Fuel (${c.gallons.toFixed(0)} gal)  -${$(c.fuel)}`,
    `Fixed costs${c.days < 7 ? " (" + c.days + "/7)" : ""}  -${$(c.fixed)}`,
    `Deposit${week.depositOn ? "" : " (skipped)"}  -${$(c.deposit)}`,
    `Total costs  -${$(c.costs)}${pm(c.costs)}`,
    "",
    `NET PROFIT ${$(c.net)}`,
    "",
    `Per mile: gross ${perMi(c.grossPerMile)} · cost ${perMi(c.costPerMile)} · profit ${c.miles > 0 ? $(c.net / c.miles) : "–"}`,
    `Per day: gross ${$(c.grossPerDay)} · profit ${$(c.netPerDay)}`,
  ].join("\n");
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

const HELP = `Forward a load message and I add it to the week of its pickup date, then reply with the rate as a plain number.

Buttons: 📊 Week (loads; pick a week when there are several), 💰 Profit (this week's totals), 🗓 Month, 📈 Totals (everything so far), ⚙️ Settings (fixed costs, MPG, fuel price and the rest). On Mondays Week/Profit show last week.
Weeks run Monday–Sunday.

Typed commands still work:

/website – a link that connects the Finance page to your loads
/clearweek – remove every load from this week (/clearweek last = last week)
/undo – bring back what /clearweek removed
/remove N – remove load number N (as listed in 📊 Week)
/days N – days worked this week (1–7); /days last N for last week
/deposit on|off – deposit this week; /deposit last off for last week
/rate N, /miles N – fix the last load you added
/history [page] – past weeks, 10 per page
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

  // A value the Settings screen asked to be typed (only a short one-line answer;
  // anything else, e.g. a forwarded load, is handled as usual).
  const ps = state.pendingSet;
  state.pendingSet = null;
  if (ps && !text.startsWith("/") && !Object.values(BTN).includes(text) && !text.includes("\n") && text.length <= 40) {
    const r = typedSetting(state, ps, text);
    return { ...out(r.reply), inline: r.inline };
  }

  // Buttons
  if (text === BTN.settings) return { ...out(""), ...settingsMenu(state) };
  if (text === BTN.week) return { ...out(""), ...weekMenu(state, now) };
  if (text === BTN.month) return { ...out(""), ...monthMenu(state, now) };
  if (text === BTN.totals) return out(viewTotals(state));
  const btn = text === BTN.profit || OLD_BTNS.includes(text) ? viewProfit : null;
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
        // Calendar weeks with loads, then the original bot's closed-week totals; newest first.
        const rows = [
          ...Object.keys(state.weeks).filter((k) => state.weeks[k].loads.length).map((k) => {
            const c = calcFor(state, k);
            return { at: addDays(k, 6), line: `${weekLabel(k)}: ${c.loads} loads, ${mi(c.miles)} mi, gross ${$(c.gross)}, net ${$(c.net)}` };
          }),
          ...state.history.map((h) => ({ at: String(h.date), line: `${h.date}: ${h.loads} loads, ${mi(h.miles || 0)} mi, gross ${$(h.gross || 0)}, net ${$(h.net || 0)}` })),
        ].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
        if (!rows.length) return out("No weeks with loads yet.");
        const size = 10, pages = Math.ceil(rows.length / size);
        const page = args.length ? Number(args[0]) : 1;
        if (args.length > 1 || !Number.isSafeInteger(page) || page < 1 || page > pages) return out(`Use /history with a page from 1 to ${pages}.`);
        const shown = rows.slice((page - 1) * size, page * size).map((r) => r.line);
        return out(pages > 1 ? `Week history · page ${page}/${pages}\n${shown.join("\n")}` : shown.join("\n"));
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
  // Every week is kept (no cut-off): /history, Totals and the Finance page need them all.

  const headLine = `Load ${p.loadNo || ""}${p.broker ? " (" + p.broker + ")" : ""}\n${p.pu.zip || "?"} → ${p.del.zip || "?"}` +
    (miles != null ? ` · ${mi(miles)} mi${p.dh ? ` (deadhead ${mi(p.dh)})` : ""}` : "") +
    (start !== cur ? `\nGoes to week ${weekLabel(start)}${date ? "" : ""}` : "");
  const ask = nextAsk(state);
  if (!ask) { const f = lastLoad(state); return out(loadLine(f.l, f.start, cur) + "\n" + weekBrief(state, f.start, cur), true, false); }
  return out(`${headLine}\n${note}${ask}`, false, false);
}

// ---- Week / Month / Totals menus
const weeksWithLoads = (state) => Object.keys(state.weeks).filter((k) => state.weeks[k].loads.length).sort().reverse();
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthName = (ym) => `${MONTHS[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}`;

// One week with loads (or none): show it right away. Several: buttons to choose.
export function weekMenu(state, now) {
  const ks = weeksWithLoads(state);
  if (ks.length <= 1) {
    if (ks.length === 1) return { reply: viewWeek(state, ks[0], ks[0] === weekStart(now, state.settings.tz) ? "This week" : "Week") };
    const p = pickWeek(state, now);
    return { reply: viewWeek(state, p.start, p.title) + p.foot };
  }
  const cur = weekStart(now, state.settings.tz);
  const rows = ks.slice(0, 12).map((k) => {
    const c = calcFor(state, k);
    const tag = k === cur ? "This week" : k === addDays(cur, -7) ? "Last week" : weekLabel(k);
    return [{ text: `${tag} · ${c.loads} load(s) · ${$(c.gross)}`, callback_data: "w:" + k }];
  });
  return { reply: "Which week?", inline: [...rows, CLOSE] };
}

// Totals for any set of weeks; with a month, loads count by their date and
// weekly costs (fixed, deposit, days) by the share of the week's days in that month.
function aggregate(state, ym = null) {
  const a = { loads: 0, miles: 0, days: 0, gross: 0, share: 0, truck: 0, gallons: 0, fuel: 0, fixed: 0, deposit: 0, first: null, last: null };
  for (const k of Object.keys(state.weeks).sort()) {
    const w = state.weeks[k];
    if (!w.loads.length) continue;
    const S = settingsFor(state, k), c = calcWeek(S, w);
    let frac = 1, inLoads = w.loads;
    if (ym) {
      frac = [0, 1, 2, 3, 4, 5, 6].filter((d) => addDays(k, d).slice(0, 7) === ym).length / 7;
      inLoads = w.loads.filter((l) => (l.date || k).slice(0, 7) === ym);
      if (!frac && !inLoads.length) continue;
    }
    for (const l of inLoads) {
      const m = l.miles || 0, r = l.rate || 0;
      a.loads++; a.miles += m; a.gross += r;
      a.share += (r * S.share) / 100; a.truck += m * S.rate;
      const g = S.mpg > 0 ? m / S.mpg : 0;
      a.gallons += g; a.fuel += g * S.fuel;
    }
    a.fixed += c.fixed * frac; a.deposit += c.deposit * frac; a.days += c.days * frac;
    a.first ||= k; a.last = k;
  }
  a.costs = a.share + a.truck + a.fuel + a.fixed + a.deposit;
  a.net = a.gross - a.costs;
  return a;
}

function viewAgg(title, a) {
  const pm = (v) => (a.miles > 0 ? `  (${$(v / a.miles)}/mi)` : "");
  const d = Math.round(a.days * 10) / 10;
  return [
    title,
    `${a.loads} load(s) · ${mi(a.miles)} mi · ${d} days worked`,
    "",
    `GROSS ${$(a.gross)}${pm(a.gross)}`,
    "",
    `Company share  -${$(a.share)}`,
    `Truck mileage  -${$(a.truck)}`,
    `Fuel (${a.gallons.toFixed(0)} gal)  -${$(a.fuel)}`,
    `Fixed costs  -${$(a.fixed)}`,
    `Deposit  -${$(a.deposit)}`,
    `Total costs  -${$(a.costs)}${pm(a.costs)}`,
    "",
    `NET PROFIT ${$(a.net)}`,
    "",
    `Per mile: gross ${a.miles > 0 ? $(a.gross / a.miles) : "–"} · cost ${a.miles > 0 ? $(a.costs / a.miles) : "–"} · profit ${a.miles > 0 ? $(a.net / a.miles) : "–"}`,
    `Per day: gross ${a.days > 0 ? $(a.gross / a.days) : "–"} · profit ${a.days > 0 ? $(a.net / a.days) : "–"}`,
  ].join("\n");
}

const monthsWithLoads = (state) => {
  const set = new Set();
  for (const k of Object.keys(state.weeks)) for (const l of state.weeks[k].loads) set.add((l.date || k).slice(0, 7));
  return [...set].sort().reverse();
};
export const viewMonth = (state, ym) => viewAgg(`${monthName(ym)}`, aggregate(state, ym));

export function monthMenu(state, now) {
  const ms = monthsWithLoads(state);
  const { y, m } = localDay(now, state.settings.tz);
  const curM = `${y}-${String(m).padStart(2, "0")}`;
  if (ms.length <= 1) return { reply: viewMonth(state, ms[0] || curM) };
  return {
    reply: "Which month?",
    inline: [...ms.slice(0, 12).map((ym) => [{ text: `${monthName(ym)} · ${$(aggregate(state, ym).gross)}`, callback_data: "m:" + ym }]), CLOSE],
  };
}

export function viewTotals(state) {
  const a = aggregate(state);
  if (!a.loads) return "TOTALS\nNo loads yet.";
  return viewAgg(`TOTALS (${weekLabel(a.first).split(" – ")[0]} – ${weekLabel(a.last).split(" – ")[1]})`, a);
}

// ---- Settings (all by buttons; a value can also be typed after "✏️ Type")
const r4 = (v) => Math.round(v * 1e4) / 1e4;
const num = (t) => parseFloat(String(t).replace(/[$,%\s]/g, ""));
const SETTINGS = {
  mpg: { label: "⛽ MPG", fmt: (v) => `${v} mi/gal`, steps: [0.1, 0.5], min: 0.1 },
  fuel: { label: "⛽ Fuel price", fmt: (v) => `${$(v)}/gal`, steps: [0.05, 0.25], min: 0 },
  share: { label: "🏢 Company share", fmt: (v) => `${v}%`, steps: [1, 5], min: 0, max: 100 },
  rate: { label: "🚛 Truck mileage", fmt: (v) => `${$(v)}/mi`, steps: [0.01, 0.05], min: 0 },
  dep: { label: "🔒 Deposit per week", fmt: $, steps: [25, 100], min: 0 },
  cap: { label: "🔒 Deposit total", fmt: $, steps: [100, 500], min: 0 },
  paid: { label: "🔒 Deposit already paid", fmt: $, steps: [50, 250], min: 0 },
};
const back = (to, text = "◀ Settings") => [{ text, callback_data: to }];
// ◀ Back / ✖ Close: leaves the screen and shows this week's profit with the bottom buttons.
const CLOSE = [{ text: "✖ Close", callback_data: "X" }];
export function mainView(state, now) {
  const p = pickWeek(state, now);
  return viewProfit(state, p.start, p.title) + p.foot;
}
const fixedLine = (f) => `${f[0]} · ${$(f[1])}${f[2] ? " · by days" : ""}`;

export function settingsMenu(state, note = "") {
  const S = state.settings;
  const total = S.fixed.reduce((a, f) => a + f[1], 0);
  return {
    reply: `${note ? note + "\n\n" : ""}⚙️ SETTINGS\nTap one to change it.`,
    inline: [
      [{ text: `📋 Fixed costs · ${$(total)}/week`, callback_data: "F" }],
      ...Object.entries(SETTINGS).map(([k, d]) => [{ text: `${d.label}: ${d.fmt(S[k])}`, callback_data: "s:" + k }]),
      [{ text: `📅 Week counted by: ${S.weekby === "delivery" ? "delivery date" : "pickup date"}`, callback_data: "wb" }],
      [{ text: `🏠 Home zip: ${S.home || "not set"}`, callback_data: "s:home" }],
      [{ text: "◀ Back", callback_data: "X" }],
    ],
  };
}
function settingEdit(state, k, note = "") {
  const S = state.settings, d = SETTINGS[k];
  const head = note ? note + "\n\n" : "";
  if (k === "home") return {
    reply: `${head}🏠 Home zip: ${S.home || "not set"}\nUsed for deadhead miles when a load has no miles.`,
    inline: [[{ text: "✏️ Type a zip", callback_data: "t:home" }], ...(S.home ? [[{ text: "Clear", callback_data: "hc" }]] : []), back("S")],
  };
  const [a, b] = d.steps;
  return {
    reply: `${head}${d.label}: ${d.fmt(S[k])}\nTap − / + or type a number.`,
    inline: [
      [-b, -a, a, b].map((x) => ({ text: (x > 0 ? "+" : "−") + Math.abs(x), callback_data: `a:${k}:${x}` })),
      [{ text: "✏️ Type a number", callback_data: "t:" + k }],
      back("S"),
    ],
  };
}
function fixedMenu(state, note = "") {
  const F = state.settings.fixed;
  const total = F.reduce((a, f) => a + f[1], 0);
  return {
    reply: `${note ? note + "\n\n" : ""}📋 FIXED COSTS (per week): ${$(total)}\n"by days" = counted only for days worked.\nTap one to change it.`,
    inline: [
      ...F.map((f, i) => [{ text: fixedLine(f), callback_data: "f:" + i }]),
      [{ text: "➕ Add a cost", callback_data: "fa" }],
      back("S"),
    ],
  };
}
function fixedEdit(state, i, note = "") {
  const f = state.settings.fixed[i];
  if (!f) return fixedMenu(state);
  return {
    reply: `${note ? note + "\n\n" : ""}${f[0]}: ${$(f[1])} per week\nCounted by days worked: ${f[2] ? "yes" : "no (full amount every week)"}`,
    inline: [
      [-50, -10, 10, 50].map((x) => ({ text: (x > 0 ? "+" : "−") + Math.abs(x), callback_data: `fd:${i}:${x}` })),
      [{ text: "✏️ Type the amount", callback_data: "ft:" + i }],
      [{ text: f[2] ? "By days worked: yes (tap for no)" : "By days worked: no (tap for yes)", callback_data: "fp:" + i }],
      [{ text: "🗑 Remove", callback_data: "fr:" + i }],
      back("F", "◀ Fixed costs"),
    ],
  };
}
function setValue(state, k, v) {
  const d = SETTINGS[k];
  if (!(v >= d.min) || (d.max != null && v > d.max)) return false;
  state.settings[k] = r4(v);
  return true;
}
// The answer to "✏️ Type …".
function typedSetting(state, ps, text) {
  const S = state.settings;
  const again = (msg, cancel) => { state.pendingSet = ps; return { reply: msg, inline: [back(cancel, "Cancel")] }; };
  if (ps === "home") {
    const z = text.match(/^\d{5}$/);
    if (!z) return again("Send a 5-digit zip, e.g. 60601.", "s:home");
    S.home = z[0];
    return settingEdit(state, "home", "✅ Saved.");
  }
  if (ps in SETTINGS) {
    if (!setValue(state, ps, num(text))) return again(`Send just a number for ${SETTINGS[ps].label}, e.g. ${S[ps]}.`, "s:" + ps);
    return settingEdit(state, ps, "✅ Saved.");
  }
  if (ps.startsWith("fx:")) {
    const i = +ps.slice(3), v = num(text);
    if (!S.fixed[i]) return fixedMenu(state);
    if (!(v >= 0)) return again(`Send the weekly amount for ${S.fixed[i][0]}, e.g. 350.`, "f:" + i);
    S.fixed[i][1] = r4(v);
    return fixedEdit(state, i, "✅ Saved.");
  }
  if (ps === "fadd") {
    const m = text.match(/^(.*\S)\s+\$?([\d,]+(?:\.\d+)?)$/);
    if (!m) return again("Send the name and the weekly amount, e.g. Parking 40", "F");
    const name = m[1].trim(), v = num(m[2]);
    const i0 = S.fixed.findIndex((f) => f[0].toLowerCase() === name.toLowerCase());
    if (i0 >= 0) S.fixed[i0][1] = v; else S.fixed.push([name, v, 0]);
    return fixedEdit(state, i0 >= 0 ? i0 : S.fixed.length - 1, "✅ Saved.");
  }
  return settingsMenu(state);
}
function settingsCallback(state, data) {
  const S = state.settings;
  const [c, a, b] = data.split(":");
  switch (c) {
    case "S": return settingsMenu(state);
    case "F": return fixedMenu(state);
    case "wb": S.weekby = S.weekby === "delivery" ? "pickup" : "delivery"; return settingsMenu(state, "✅ Saved. New loads go to the week of their " + S.weekby + " date.");
    case "hc": S.home = ""; return settingEdit(state, "home", "✅ Cleared.");
    case "s": return a in SETTINGS || a === "home" ? settingEdit(state, a) : settingsMenu(state);
    case "a": {
      if (!(a in SETTINGS)) return settingsMenu(state);
      return settingEdit(state, a, setValue(state, a, S[a] + parseFloat(b)) ? "" : "Can't go lower.");
    }
    case "t": {
      if (!(a in SETTINGS) && a !== "home") return settingsMenu(state);
      state.pendingSet = a;
      const d = SETTINGS[a];
      return { reply: a === "home" ? "Type your home zip (5 digits)." : `Type the new ${d.label.slice(2).trim()} (now ${d.fmt(S[a])}).`, inline: [back("s:" + a, "Cancel")] };
    }
    case "fa": state.pendingSet = "fadd"; return { reply: "Type the name and the weekly amount, e.g.\nParking 40", inline: [back("F", "Cancel")] };
    case "f": return fixedEdit(state, +a);
    case "fd": {
      const f = S.fixed[+a];
      if (!f) return fixedMenu(state);
      f[1] = r4(Math.max(0, f[1] + parseFloat(b)));
      return fixedEdit(state, +a);
    }
    case "ft": {
      if (!S.fixed[+a]) return fixedMenu(state);
      state.pendingSet = "fx:" + a;
      return { reply: `Type the weekly amount for ${S.fixed[+a][0]} (now ${$(S.fixed[+a][1])}).`, inline: [back("f:" + a, "Cancel")] };
    }
    case "fp": { const f = S.fixed[+a]; if (!f) return fixedMenu(state); f[2] = f[2] ? 0 : 1; return fixedEdit(state, +a); }
    case "fr": {
      const f = S.fixed[+a];
      if (!f) return fixedMenu(state);
      return { reply: `Remove ${f[0]} (${$(f[1])}/week)?`, inline: [[{ text: "🗑 Yes, remove", callback_data: "fR:" + a }, { text: "Cancel", callback_data: "f:" + a }]] };
    }
    case "fR": {
      const f = S.fixed[+a];
      if (!f) return fixedMenu(state);
      S.fixed.splice(+a, 1);
      return fixedMenu(state, `Removed ${f[0]}.`);
    }
  }
  return null;
}

// Inline button taps: "w:<monday>", "m:<yyyy-mm>", "W" / "M" back to the list,
// and the Settings screens (settingsCallback). The returned state is saved.
export function handleCallback(data, stateIn, deps = {}) {
  const state = normalize(stateIn);
  const now = deps.now || new Date();
  state.pendingSet = null; // a tap cancels a "type a value" request; settingsCallback may set it again
  if (data === "X") return { state, reply: mainView(state, now), fresh: true };
  const sc = settingsCallback(state, data);
  if (sc) return { state, ...sc };
  if (data === "W") return { state, ...weekMenu(state, now) };
  if (data === "M") return { state, ...monthMenu(state, now) };
  if (data.startsWith("w:")) {
    const k = data.slice(2);
    return { state, reply: viewWeek(state, k, "Week"), inline: [[{ text: "◀ Other weeks", callback_data: "W" }, CLOSE[0]]] };
  }
  if (data.startsWith("m:")) {
    return { state, reply: viewMonth(state, data.slice(2)), inline: [[{ text: "◀ Other months", callback_data: "M" }, CLOSE[0]]] };
  }
  return { state, reply: "That button has expired. Tap a button below." };
}
