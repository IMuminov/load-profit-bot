// The original load-profit-bot (one open week + closed-week totals in `history`).
// The live bot is now src/bot.js (calendar weeks, from weekly-net). This copy stays because the
// D1 ledger (src/ledger/*), its importer and its tests were written against this data shape.
// TODO before any D1 cutover: port the ledger to calendar weeks (docs/CUTOVER.md).
import { DEFAULT_SETTINGS, calcWeek } from "../calc.js";
import { parseLoad } from "../parse.js";

export const freshWeek = () => ({ loads: [], days: 7, depositOn: true });
export function newState() {
  return { settings: structuredClone(DEFAULT_SETTINGS), week: freshWeek(), history: [], pending: null, lastZip: null };
}
export function normalize(s) {
  const d = newState();
  s = s || d;
  s.settings = Object.assign(structuredClone(DEFAULT_SETTINGS), s.settings || {});
  s.week = Object.assign(freshWeek(), s.week || {});
  s.history ||= [];
  return s;
}

const $ = (v) => (v < 0 ? "-" : "") + "$" + Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const mi = (v) => Math.round(v).toLocaleString("en-US");

function summary(S, week, title) {
  const c = calcWeek(S, week);
  const lines = [title, ""];
  week.loads.forEach((l, i) =>
    lines.push(`${i + 1}. ${l.loadNo || "load"}  ${l.miles != null ? mi(l.miles) + " mi" : "miles ?"}  ${l.rate != null ? $(l.rate) : "rate ?"}`));
  lines.push("", `Loads ${c.loads} · ${mi(c.miles)} mi · ${c.days}/7 days`, `Gross ${$(c.gross)}`,
    `- Company ${S.share}%  ${$(c.share)}`,
    `- Truck ${$(S.rate)}/mi  ${$(c.truck)}`,
    `- Fuel ${c.gallons.toFixed(1)} gal  ${$(c.fuel)}`,
    `- Deposit  ${$(c.deposit)}${week.depositOn ? "" : " (skipped)"}`,
    `- Fixed${c.days < 7 ? " (prorated)" : ""}  ${$(c.fixed)}`,
    `Total costs ${$(c.costs)}`, "",
    `NET ${$(c.net)}`,
    `Cost/mile ${c.costPerMile == null ? "–" : $(c.costPerMile)} · Net/day ${$(c.netPerDay)}`);
  return lines.join("\n");
}

function nextAsk(state) {
  const l = state.week.loads.at(-1);
  if (!l) { state.pending = null; return ""; }
  if (l.miles == null) { state.pending = "miles"; return "Miles not found. Reply with the miles (just a number)."; }
  if (l.rate == null) { state.pending = "rate"; return "What is the rate for this load? Reply with the amount (just a number)."; }
  state.pending = null;
  return "";
}

const HELP = `Forward a load message and I add it to this week.
Then reply with the rate as a plain number.

/week – this week's totals
/days N – days worked (1–7), prorates insurance, trailer, truck rent
/deposit on|off – charge the deposit this week
/rate N – set rate of last load
/miles N – set miles of last load
/remove N – remove load number N
/newweek – close the week and start a new one
/history [page] – past weeks, 10 per page
/set mpg|fuel|share|rate|dep|cap|paid|home VALUE
/fixed – list fixed costs
/fixed NAME AMOUNT [p] – add or change (p = prorate)
/fixed remove NAME`;

// deps: { zipMiles(from,to) -> miles | null }
export async function handle(textIn, state, deps = {}) {
  state = normalize(state);
  const S = state.settings, W = state.week;
  const text = textIn.trim();
  const reply = (t) => ({ state, reply: t });

  if (text.startsWith("/")) {
    const [cmdRaw, ...args] = text.split(/\s+/);
    const cmd = cmdRaw.split("@")[0].toLowerCase();
    const arg = args.join(" ");
    const last = W.loads.at(-1);
    const n = parseFloat(args[0]);
    switch (cmd) {
      case "/start": case "/help": return reply(HELP);
      case "/week": return reply(summary(S, W, "This week"));
      case "/days":
        if (!(n >= 1 && n <= 7)) return reply("Use /days 1 … 7");
        W.days = Math.round(n);
        return reply(summary(S, W, `Days worked: ${W.days}/7`));
      case "/deposit":
        if (!/^(on|off)$/i.test(arg)) return reply("Use /deposit on or /deposit off");
        W.depositOn = /on/i.test(arg);
        return reply(summary(S, W, `Deposit ${W.depositOn ? "on" : "off"} this week`));
      case "/rate": case "/miles": {
        if (!last) return reply("No load yet.");
        if (!(n >= 0)) return reply(`Use ${cmd} 1234`);
        last[cmd.slice(1)] = n;
        const ask = nextAsk(state);
        return reply(ask || summary(S, W, `Updated ${last.loadNo || "load"}`));
      }
      case "/remove": {
        if (!(n >= 1 && n <= W.loads.length)) return reply("Use /remove N (number from /week)");
        W.loads.splice(n - 1, 1);
        state.pending = null;
        return reply(summary(S, W, "Removed"));
      }
      case "/set": {
        const k = args[0];
        const v = args[1];
        if (!k || v == null || !(k in DEFAULT_SETTINGS) || k === "fixed") return reply("Use /set mpg|fuel|share|rate|dep|cap|paid|home VALUE");
        if (k === "home") S.home = v;
        else if (isNaN(parseFloat(v))) return reply("Value must be a number");
        else S[k] = parseFloat(v);
        return reply(`${k} = ${S[k]}`);
      }
      case "/fixed": {
        if (!args.length) return reply("Fixed costs (p = prorated by days)\n" + S.fixed.map((f) => `${f[0]}: ${$(f[1])}${f[2] ? " p" : ""}`).join("\n"));
        if (args[0].toLowerCase() === "remove") {
          const name = args.slice(1).join(" ").toLowerCase();
          const i = S.fixed.findIndex((f) => f[0].toLowerCase() === name);
          if (i < 0) return reply("No cost with that name.");
          S.fixed.splice(i, 1);
          return reply("Removed.");
        }
        const pr = /^p$/i.test(args.at(-1)) ? 1 : 0;
        const rest = pr ? args.slice(0, -1) : args;
        const amount = parseFloat(rest.at(-1));
        const name = rest.slice(0, -1).join(" ");
        if (!name || isNaN(amount)) return reply("Use /fixed NAME AMOUNT [p]");
        const i = S.fixed.findIndex((f) => f[0].toLowerCase() === name.toLowerCase());
        if (i >= 0) S.fixed[i] = [S.fixed[i][0], amount, pr]; else S.fixed.push([name, amount, pr]);
        return reply(`${name}: ${$(amount)}${pr ? " (prorated)" : ""}`);
      }
      case "/history": {
        if (!state.history.length) return reply("No closed weeks yet.");
        const pageSize = 10;
        const page = args.length ? Number(args[0]) : 1;
        const pages = Math.ceil(state.history.length / pageSize);
        if (args.length > 1 || !Number.isSafeInteger(page) || page < 1 || page > pages) {
          return reply(`Use /history with a page from 1 to ${pages}.`);
        }
        const end = state.history.length - (page - 1) * pageSize;
        const weeks = state.history.slice(Math.max(0, end - pageSize), end);
        const lines = weeks.map((h) => `${h.date}: ${h.loads} loads, ${mi(h.miles)} mi, gross ${$(h.gross)}, net ${$(h.net)}`);
        return reply(`Week history · page ${page}/${pages}\n${lines.join("\n")}`);
      }
      case "/newweek": {
        const c = calcWeek(S, W);
        const text2 = summary(S, W, "Week closed");
        state.history.push({ date: new Date().toISOString().slice(0, 10), loads: c.loads, miles: c.miles, gross: c.gross, net: c.net });
        S.paid += c.deposit; // deposit actually charged counts toward the cap
        state.week = freshWeek();
        state.pending = null;
        return reply(text2 + `\n\nNew week started. Deposit paid so far: ${$(S.paid)} of ${$(S.cap)}.`);
      }
      default: return reply("Unknown command. /help");
    }
  }

  // A plain number answers whatever the bot last asked for.
  if (/^\$?\s*[\d,]+(\.\d+)?$/.test(text) && state.pending && W.loads.length) {
    const v = parseFloat(text.replace(/[$,\s]/g, ""));
    W.loads.at(-1)[state.pending] = v;
    const ask = nextAsk(state);
    return reply(ask || summary(S, W, `Load added (${W.loads.length} this week)`));
  }

  const p = parseLoad(text);
  if (!p) return reply("I could not read that as a load. Forward the full load message, or /help.");

  if (p.loadNo && W.loads.some((l) => l.loadNo === p.loadNo)) return reply(`Load ${p.loadNo} is already in this week.`);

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
  W.loads.push({ loadNo: p.loadNo, broker: p.broker, miles, rate: null, from: p.pu.zip, to: p.del.zip, pu: p.pu.when, del: p.del.when });
  if (p.del.zip) state.lastZip = p.del.zip;

  const head = `Load ${p.loadNo || ""}${p.broker ? " (" + p.broker + ")" : ""}\n${p.pu.zip || "?"} → ${p.del.zip || "?"}` +
    (miles != null ? ` · ${mi(miles)} mi${p.dh ? ` (deadhead ${mi(p.dh)})` : ""}` : "");
  const ask = nextAsk(state);
  return reply(`${head}\n${note}${ask}`);
}
