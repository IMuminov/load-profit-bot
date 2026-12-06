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

export const freshWeek = (start = null) => ({ start, loads: [], days: 7, depositOn: true });
export function newState() {
  return { settings: structuredClone(DEFAULT_SETTINGS), week: freshWeek(), prev: null, history: [], pending: null, lastZip: null, trash: [], seen: [] };
}
export function normalize(s) {
  s = s || newState();
  s.settings = Object.assign(structuredClone(DEFAULT_SETTINGS), s.settings || {});
  s.week = Object.assign(freshWeek(), s.week || {});
  s.history ||= [];
  s.trash ||= [];
  s.seen ||= [];
  if (s.prev === undefined) s.prev = null;
  return s;
}

const $ = (v) => (v < 0 ? "-" : "") + "$" + Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const mi = (v) => Math.round(v).toLocaleString("en-US");
const perMi = (v) => (v == null ? "–" : $(v));

// ---- calendar weeks (Monday–Sunday) in the user's time zone
const WD = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
function localDay(now, tz) {
  let p;
  try {
    p = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" }).formatToParts(now);
  } catch {
    p = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" }).formatToParts(now);
  }
  const g = (t) => p.find((x) => x.type === t).value;
  return { y: +g("year"), m: +g("month"), d: +g("day"), wd: WD[g("weekday")] };
}
export function weekStart(now, tz) {
  const { y, m, d, wd } = localDay(now, tz);
  return new Date(Date.UTC(y, m - 1, d - wd)).toISOString().slice(0, 10);
}
const isMonday = (now, tz) => localDay(now, tz).wd === 0;
function weekLabel(start) {
  if (!start) return "";
  const a = new Date(start + "T00:00:00Z");
  const b = new Date(a.getTime() + 6 * 864e5);
  const f = (x) => x.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  return `${f(a)} – ${f(b)}`;
}

// Closes the current week into prev/history; the deposit charged counts toward the cap.
function closeWeek(state, newStart) {
  const S = state.settings;
  const c = calcWeek(S, state.week);
  state.prev = { week: state.week, settings: structuredClone(S) };
  state.history.push({ date: state.week.start || new Date().toISOString().slice(0, 10), loads: c.loads, miles: c.miles, gross: c.gross, net: c.net });
  state.history = state.history.slice(-52);
  S.paid += c.deposit;
  state.week = freshWeek(newStart);
  state.pending = null;
  return c;
}

// ---- views
function head(title, S, week) {
  const c = calcWeek(S, week);
  return { c, top: `${title}${week.start ? " (" + weekLabel(week.start) + ")" : ""}` };
}
function viewWeek(S, week, title) {
  const { c, top } = head(title, S, week);
  const L = [top, ""];
  week.loads.forEach((l, i) =>
    L.push(`${i + 1}. ${l.loadNo || "load"}  ${l.miles != null ? mi(l.miles) + " mi" : "miles ?"}  ${l.rate != null ? $(l.rate) : "rate ?"}`));
  if (!week.loads.length) L.push("No loads yet.");
  L.push("", `Gross ${$(c.gross)} · ${mi(c.miles)} mi · ${c.days}/7 days`,
    `Costs ${$(c.costs)}`, `NET ${$(c.net)}`, "",
    `Gross/mile ${perMi(c.grossPerMile)} · Cost/mile ${perMi(c.costPerMile)}`,
    `Net/day ${$(c.netPerDay)}`);
  return L.join("\n");
}
function viewProfit(S, week, title) {
  const { c, top } = head(title, S, week);
  return [top, "", `NET PROFIT ${$(c.net)}`, "",
    `Gross ${$(c.gross)}`, `Costs -${$(c.costs)}`,
    `Net/day ${$(c.netPerDay)} (${c.days} days)`,
    `Net/mile ${c.miles > 0 ? $(c.net / c.miles) : "–"}`].join("\n");
}
function viewGpm(S, week, title) {
  const { c, top } = head(title, S, week);
  return [top, "", `GROSS PER MILE ${perMi(c.grossPerMile)}`, "",
    `Gross ${$(c.gross)} / ${mi(c.miles)} mi`,
    `Cost/mile ${perMi(c.costPerMile)}`,
    `Net/mile ${c.miles > 0 ? $(c.net / c.miles) : "–"}`,
    `Gross/day ${$(c.grossPerDay)}`].join("\n");
}
function viewCosts(S, week, title) {
  const { c, top } = head(title, S, week);
  const pm = (v) => (c.miles > 0 ? `  (${$(v / c.miles)}/mi)` : "");
  return [top, "", `TOTAL COSTS ${$(c.costs)}${pm(c.costs)}`, "",
    `Company ${S.share}%  ${$(c.share)}${pm(c.share)}`,
    `Truck ${$(S.rate)}/mi  ${$(c.truck)}${pm(c.truck)}`,
    `Fuel ${c.gallons.toFixed(1)} gal  ${$(c.fuel)}${pm(c.fuel)}`,
    `Deposit  ${$(c.deposit)}${week.depositOn ? "" : " (skipped)"}`,
    `Fixed${c.days < 7 ? " (" + c.days + "/7 prorated)" : ""}  ${$(c.fixed)}${pm(c.fixed)}`].join("\n");
}

// On Monday the buttons show last week (the new week has just started).
function pickWeek(state, now) {
  const S = state.settings;
  if (isMonday(now, S.tz) && state.prev) {
    const n = state.week.loads.length;
    return { S: state.prev.settings, week: state.prev.week, title: "Last week", foot: n ? `\n\nToday is Monday: showing last week. ${n} load(s) already added this week.` : "\n\nToday is Monday: showing last week." };
  }
  return { S, week: state.week, title: "This week", foot: "" };
}

function loadLine(l) {
  return `✅ ${l.loadNo || "Load"}${l.broker ? " (" + l.broker + ")" : ""}  ${l.from || "?"} → ${l.to || "?"}\n${l.miles != null ? mi(l.miles) + " mi" : "miles ?"} · ${l.rate != null ? $(l.rate) : "rate ?"}${l.miles && l.rate ? " · " + $(l.rate / l.miles) + "/mi" : ""}`;
}
function weekBrief(S, week) {
  const c = calcWeek(S, week);
  return `This week: ${c.loads} load(s) · ${mi(c.miles)} mi · gross ${$(c.gross)} · net ${$(c.net)}`;
}

// Identity of a load: its load number; without one, pickup + delivery address and times.
const norm = (x) => String(x || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
export function loadKey(p) {
  if (p.loadNo) return "N:" + norm(p.loadNo);
  return "A:" + [p.pu?.address ?? p.puAddr, p.pu?.when ?? p.pu, p.del?.address ?? p.delAddr, p.del?.when ?? p.del].map(norm).join("|");
}
function isSeen(state, key) {
  const inLoads = (w) => (w?.loads || []).some((l) => l.key === key || (l.loadNo && "N:" + norm(l.loadNo) === key));
  return state.seen.includes(key) || inLoads(state.week) || inLoads(state.prev?.week);
}

function nextAsk(state) {
  const l = state.week.loads.at(-1);
  if (!l) { state.pending = null; return ""; }
  if (l.miles == null) { state.pending = "miles"; return "Miles not found. Reply with the miles (just a number)."; }
  if (l.rate == null) { state.pending = "rate"; return "What is the rate for this load? Reply with the amount (just a number)."; }
  state.pending = null;
  return "";
}

const HELP = `Forward a load message and I add it to this week, then reply with the rate as a plain number.

Buttons: Week, Profit, Gross per mile, Costs. On Mondays they show last week.
Weeks run Monday–Sunday and roll over by themselves.

/days N – days worked (1–7), prorates insurance, trailer, truck rent
/deposit on|off – charge the deposit this week
/rate N, /miles N – fix the last load
/remove N – remove load number N
/newweek – close the week now
/history – past weeks
/set mpg|fuel|share|rate|dep|cap|paid|home|tz VALUE
/fixed – list fixed costs; /fixed NAME AMOUNT [p]; /fixed remove NAME`;

// Returns { state, reply, keep, notices, cleanInput }.
//   keep: the reply is worth keeping in the chat (load confirmations, week summaries).
//   cleanInput: the user's own message can be deleted (button taps, commands, numbers).
// deps: { zipMiles(from,to), now: Date }
export async function handle(textIn, state, deps = {}) {
  state = normalize(state);
  const now = deps.now || new Date();
  const S = state.settings;
  const notices = [];

  // Automatic Monday rollover.
  const ws = weekStart(now, S.tz);
  if (!state.week.start) state.week.start = ws;
  else if (state.week.start < ws) {
    const c = closeWeek(state, ws);
    notices.push(viewWeek(state.prev.settings, state.prev.week, "Week closed") + `\n\nNew week started. Deposit paid so far: ${$(S.paid)} of ${$(S.cap)}.`);
    void c;
  }
  const W = state.week;
  const text = textIn.trim();
  const out = (reply, keep = false, cleanInput = true) => ({ state, reply, keep, notices, cleanInput });

  // Buttons
  const btn = { [BTN.week]: viewWeek, [BTN.profit]: viewProfit, [BTN.gpm]: viewGpm, [BTN.costs]: viewCosts }[text];
  if (btn) {
    const p = pickWeek(state, now);
    return out(btn(p.S, p.week, p.title) + p.foot);
  }

  if (text.startsWith("/")) {
    const [cmdRaw, ...args] = text.split(/\s+/);
    const cmd = cmdRaw.split("@")[0].toLowerCase();
    const arg = args.join(" ");
    const last = W.loads.at(-1);
    const n = parseFloat(args[0]);
    switch (cmd) {
      case "/start": case "/help": return out(HELP);
      case "/week": { const p = pickWeek(state, now); return out(viewWeek(p.S, p.week, p.title) + p.foot); }
      case "/thisweek": return out(viewWeek(S, W, "This week"));
      case "/days":
        if (!(n >= 1 && n <= 7)) return out("Use /days 1 … 7");
        W.days = Math.round(n);
        return out(viewWeek(S, W, `Days worked: ${W.days}/7 — this week`));
      case "/deposit":
        if (!/^(on|off)$/i.test(arg)) return out("Use /deposit on or /deposit off");
        W.depositOn = /on/i.test(arg);
        return out(viewWeek(S, W, `Deposit ${W.depositOn ? "on" : "off"} — this week`));
      case "/rate": case "/miles": {
        if (!last) return out("No load yet.");
        if (!(n >= 0)) return out(`Use ${cmd} 1234`);
        last[cmd.slice(1)] = n;
        const ask = nextAsk(state);
        return ask ? out(ask) : out(loadLine(last) + "\n" + weekBrief(S, W), true);
      }
      case "/remove": {
        if (!(n >= 1 && n <= W.loads.length)) return out("Use /remove N (number from 📊 Week)");
        const [r] = W.loads.splice(n - 1, 1);
        if (r.key) state.seen = state.seen.filter((k) => k !== r.key); // removed: may be added again
        state.pending = null;
        return out(`Removed ${r.loadNo || "load " + n}.\n` + weekBrief(S, W), true);
      }
      case "/set": {
        const k = args[0];
        const v = args[1];
        if (!k || v == null || !(k in DEFAULT_SETTINGS) || k === "fixed") return out("Use /set mpg|fuel|share|rate|dep|cap|paid|home|tz VALUE");
        if (k === "home") S.home = v;
        else if (k === "tz") {
          try { new Intl.DateTimeFormat("en-US", { timeZone: v }); S.tz = v; } catch { return out("Unknown time zone. Example: America/Chicago"); }
        } else if (isNaN(parseFloat(v))) return out("Value must be a number");
        else S[k] = parseFloat(v);
        return out(`${k} = ${S[k]}`);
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
      case "/history":
        return out(state.history.length
          ? state.history.slice(-10).map((h) => `${weekLabel(h.date) || h.date}: ${h.loads} loads, ${mi(h.miles)} mi, gross ${$(h.gross)}, net ${$(h.net)}`).join("\n")
          : "No closed weeks yet.");
      case "/newweek": {
        if (!W.loads.length) return out("This week has no loads yet; nothing to close.");
        closeWeek(state, ws);
        return out(viewWeek(state.prev.settings, state.prev.week, "Week closed") + `\n\nNew week started. Deposit paid so far: ${$(S.paid)} of ${$(S.cap)}.`, true);
      }
      default: return out("Unknown command. /help");
    }
  }

  // A plain number answers whatever the bot last asked for.
  if (/^\$?\s*[\d,]+(\.\d+)?$/.test(text) && state.pending && W.loads.length) {
    const v = parseFloat(text.replace(/[$,\s]/g, ""));
    const l = W.loads.at(-1);
    l[state.pending] = v;
    const ask = nextAsk(state);
    return ask ? out(ask) : out(loadLine(l) + "\n" + weekBrief(S, W), true);
  }

  const p = parseLoad(text);
  if (!p) return out("I could not read that as a load. Forward the full load message, or tap a button below.");

  // Duplicate (same load number, or same stops and times): count it once, remove the repeat.
  const key = loadKey(p);
  if (isSeen(state, key)) return out(`Already counted: ${p.loadNo || (p.pu.zip || "?") + " → " + (p.del.zip || "?")}. Ignored the repeat.`);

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
  W.loads.push({ key, loadNo: p.loadNo, broker: p.broker, miles, rate: null, from: p.pu.zip, to: p.del.zip, pu: p.pu.when, del: p.del.when });
  state.seen = [...state.seen, key].slice(-300);
  if (p.del.zip) state.lastZip = p.del.zip;

  const headLine = `Load ${p.loadNo || ""}${p.broker ? " (" + p.broker + ")" : ""}\n${p.pu.zip || "?"} → ${p.del.zip || "?"}` +
    (miles != null ? ` · ${mi(miles)} mi${p.dh ? ` (deadhead ${mi(p.dh)})` : ""}` : "");
  const ask = nextAsk(state);
  // The forwarded load itself is kept; this question is temporary.
  return out(`${headLine}\n${note}${ask}`, false, false);
}
