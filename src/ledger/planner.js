// Telegram text -> { reply, ops }. Pure apart from the injected zipMiles/history. Keeps the legacy command set.
import { parseLoad } from "../parse.js";
import { LEDGER_DEFAULTS, NUMERIC_KEYS } from "./settings.js";
import { deriveEntries } from "./aggregate.js";
import { project } from "./ops.js";
import { summaryText, mi } from "./format.js";
import { fmtUsd, toCents } from "./money.js";
import { parseLoadDate } from "./dates.js";

const HELP = `Forward a load message and I add it to this week.
Then reply to my message with the rate as a plain number.

/week – this week's totals
/days N – days worked (1–7), prorates insurance, trailer, truck rent
/deposit on|off – charge the deposit this week
/rate N [LOAD] – set rate (default: the load you replied to, else the last load)
/miles N [LOAD] – set miles
/remove N – remove load number N
/newweek – close the week and start a new one
/history [page] – past weeks, 10 per page
/set mpg|fuel|share|rate|dep|cap|paid|home|timezone VALUE
/fixed – list fixed costs
/fixed NAME AMOUNT [p] – add or change (p = prorate)
/fixed remove NAME`;

const needs = (l) => (l.miles == null ? "miles" : l.rate_cents == null ? "rate" : null);

/** Which load/field the bot asks about next: the load just touched first, then the newest load still missing something. */
function nextAsk(c, preferId) {
  const order = [...c.loads].reverse();
  if (preferId) order.sort((a, b) => (a.id === preferId ? -1 : b.id === preferId ? 1 : 0));
  for (const l of order) {
    const k = needs(l);
    if (k) return { kind: k, load: l };
  }
  return null;
}
const askText = (a) => `Load ${a.load.load_ref || a.load.seq}: ${a.kind === "miles" ? "Miles not found. Reply with the miles (just a number)." : "What is the rate for this load? Reply with the amount (just a number)."}`;

export async function planMessage(textIn, ctx, deps = {}, extra = {}) {
  const text = textIn.trim();
  const reply = (r, ops = []) => ({ reply: r, ops });
  const S = ctx.S, W = ctx.week;
  const byRef = (ref) => ref && ctx.loads.find((l) => String(l.load_ref).toLowerCase() === String(ref).toLowerCase());
  const repliedRef = extra.replyToText && (extra.replyToText.match(/^Load\s+([A-Za-z0-9-]+)/m) || [])[1];
  const repliedLoad = byRef(repliedRef);

  // finish a mutation: add the pending/ask ops, project the result for the reply text
  const finish = (ops, title, preferId) => {
    let c = project(ctx, ops);
    const ask = nextAsk(c, preferId);
    const pend = { t: "setPending", kind: ask ? ask.kind : null, load_id: ask ? ask.load.id : null };
    const all = [...ops, pend];
    c = project(ctx, all);
    return { reply: ask ? askText(ask) + (title ? `\n(${title})` : "") : summaryText(c, title), ops: all };
  };
  const setField = (load, kind, value) => {
    const entry = { id: `ent:rev:${load.id}`, week_id: W.id, load_id: load.id, category: "freight_revenue", amount_cents: toCents(value),
      posting_date: load.delivery_date || ctx.today, description: `Freight ${load.load_ref || "load " + load.seq}`, status: "actual", supersedes_id: null, source: "telegram", source_id: extra.updateId == null ? null : String(extra.updateId), voided_at: null };
    return kind === "miles" ? { t: "setMiles", id: load.id, miles: value } : { t: "setRate", id: load.id, rate_cents: toCents(value), entry };
  };

  if (text.startsWith("/")) {
    const [cmdRaw, ...args] = text.split(/\s+/);
    const cmd = cmdRaw.split("@")[0].toLowerCase();
    const arg = args.join(" ");
    const n = parseFloat(args[0]);
    switch (cmd) {
      case "/start": case "/help": return reply(HELP);
      case "/week": return reply(summaryText(ctx, "This week"));
      case "/days": {
        if (!(n >= 1 && n <= 7)) return reply("Use /days 1 … 7");
        const days = Math.round(n);
        const ops = [{ t: "setWeek", fields: { days } }];
        return reply(summaryText(project(ctx, ops), `Days worked: ${days}/7`), ops);
      }
      case "/deposit": {
        if (!/^(on|off)$/i.test(arg)) return reply("Use /deposit on or /deposit off");
        const on = /on/i.test(arg);
        const ops = [{ t: "setWeek", fields: { deposit_on: on ? 1 : 0 } }];
        return reply(summaryText(project(ctx, ops), `Deposit ${on ? "on" : "off"} this week`), ops);
      }
      case "/rate": case "/miles": {
        const target = byRef(args[1]) || repliedLoad || ctx.loads.at(-1);
        if (!target) return reply("No load yet.");
        if (!(n >= 0)) return reply(`Use ${cmd} 1234`);
        return finish([setField(target, cmd.slice(1), n)], `Updated ${target.load_ref || "load"}`, target.id);
      }
      case "/remove": {
        if (!(n >= 1 && n <= ctx.loads.length)) return reply("Use /remove N (number from /week)");
        const l = ctx.loads[n - 1];
        const ops = [{ t: "removeLoad", id: l.id }, { t: "setPending", kind: null, load_id: null }];
        return reply(summaryText(project(ctx, ops), "Removed"), ops);
      }
      case "/set": {
        const [k, v] = args;
        const keys = [...NUMERIC_KEYS, "home", "timezone"];
        if (!k || v == null || !keys.includes(k)) return reply("Use /set mpg|fuel|share|rate|dep|cap|paid|home|timezone VALUE");
        let value;
        if (k === "home") value = v;
        else if (k === "timezone") {
          try { new Intl.DateTimeFormat("en-US", { timeZone: v }); } catch { return reply("Unknown timezone. Example: America/New_York"); }
          value = v;
        } else if (!Number.isFinite(parseFloat(v))) return reply("Value must be a number");
        else value = parseFloat(v);
        return reply(`${k} = ${value}`, [{ t: "setSetting", key: k, value }]);
      }
      case "/fixed": {
        const fixed = structuredClone(S.fixed);
        if (!args.length) return reply("Fixed costs (p = prorated by days)\n" + fixed.map((f) => `${f[0]}: ${fmtUsd(toCents(f[1]))}${f[2] ? " p" : ""}`).join("\n"));
        const save = (r) => reply(r, [{ t: "setSetting", key: "fixed", value: fixed }]);
        if (args[0].toLowerCase() === "remove") {
          const name = args.slice(1).join(" ").toLowerCase();
          const i = fixed.findIndex((f) => f[0].toLowerCase() === name);
          if (i < 0) return reply("No cost with that name.");
          fixed.splice(i, 1);
          return save("Removed.");
        }
        const pr = /^p$/i.test(args.at(-1)) ? 1 : 0;
        const rest = pr ? args.slice(0, -1) : args;
        const amount = parseFloat(rest.at(-1));
        const name = rest.slice(0, -1).join(" ");
        if (!name || isNaN(amount)) return reply("Use /fixed NAME AMOUNT [p]");
        const i = fixed.findIndex((f) => f[0].toLowerCase() === name.toLowerCase());
        if (i >= 0) fixed[i] = [fixed[i][0], amount, pr]; else fixed.push([name, amount, pr]);
        return save(`${name}: ${fmtUsd(toCents(amount))}${pr ? " (prorated)" : ""}`);
      }
      case "/history": {
        const h = await deps.history({ page: args.length ? Number(args[0]) : 1, extraArgs: args.length > 1 });
        return reply(h);
      }
      case "/newweek": {
        const endDate = ctx.today;
        const derived = deriveEntries(S, W, ctx.loads, ctx.entries, { weekDate: W.start_date || ctx.today, endDate });
        const dep = derived.find((e) => e.category === "deposit");
        const ops = [{ t: "closeWeek", newWeekId: `wk:tg:${extra.updateId ?? ctx.now}`, endDate, entries: derived, paidDelta: dep ? dep.amount_cents / 100 : 0 }];
        const text2 = summaryText({ ...ctx }, "Week closed");
        const after = project(ctx, ops);
        return reply(`${text2}\n\nNew week started. Deposit paid so far: ${fmtUsd(toCents(after.S.paid))} of ${fmtUsd(toCents(S.cap))}.`, ops);
      }
      default: return reply("Unknown command. /help");
    }
  }

  // A plain number answers what the bot asked: the load you replied to, else the load it last asked about.
  if (/^\$?\s*[\d,]+(\.\d+)?$/.test(text)) {
    const target = repliedLoad || ctx.loads.find((l) => l.id === ctx.bot.pending_load_id);
    if (target && (repliedLoad || ctx.bot.pending_kind)) {
      const kind = repliedLoad ? (ctx.bot.pending_load_id === target.id && ctx.bot.pending_kind) || needs(target) : ctx.bot.pending_kind;
      if (!kind) return reply(`Load ${target.load_ref || ""} already has miles and a rate. Use /rate N or /miles N to change them.`);
      const v = parseFloat(text.replace(/[$,\s]/g, ""));
      const n2 = ctx.loads.length;
      return finish([setField(target, kind, v)], `Load updated (${n2} this week)`, null);
    }
  }

  const p = parseLoad(text);
  if (!p) return reply("I could not read that as a load. Forward the full load message, or /help.");
  if (p.loadNo && ctx.loads.some((l) => l.load_ref === p.loadNo)) return reply(`Load ${p.loadNo} is already in this week.`);

  let miles = p.miles, note = "", source = p.miles != null ? "broker" : null, loaded = p.loaded, dead = p.dh;
  if (miles == null && p.pu.zip && p.del.zip && deps.zipMiles) {
    try {
      const from = ctx.bot.last_zip || S.home || null;
      const dh = from && from !== p.pu.zip ? await deps.zipMiles(from, p.pu.zip) : 0;
      const ld = await deps.zipMiles(p.pu.zip, p.del.zip);
      miles = dh + ld; loaded = ld; dead = dh; source = "zip_route";
      note = `Miles estimated from zips: ${mi(dh)} deadhead + ${mi(ld)} loaded.\n`;
    } catch { note = "Route lookup failed.\n"; }
  }
  const id = `ld:tg:${extra.updateId ?? ctx.now}`;
  const load = {
    id, week_id: W.id, seq: (ctx.loads.reduce((a, l) => Math.max(a, l.seq), 0)) + 1, broker: p.broker, load_ref: p.loadNo,
    pu_zip: p.pu.zip, pu_address: p.pu.address, pu_when: p.pu.when, del_zip: p.del.zip, del_address: p.del.address, del_when: p.del.when,
    delivery_date: parseLoadDate(p.del.when), rate_cents: null, status: "rate_pending",
    loaded_miles: loaded ?? null, deadhead_miles: dead ?? null, miles: miles ?? null, miles_source: source, revision: 1,
  };
  const ops = [{ t: "addLoad", load }];
  if (p.del.zip) ops.push({ t: "setLastZip", zip: p.del.zip });
  const f = finish(ops, null, id);
  const head = `Load ${p.loadNo || ""}${p.broker ? " (" + p.broker + ")" : ""}\n${p.pu.zip || "?"} → ${p.del.zip || "?"}` +
    (miles != null ? ` · ${mi(miles)} mi${p.dh ? ` (deadhead ${mi(p.dh)})` : ""}` : "");
  // the ask line also starts with "Load <ref>", so replying to either message resolves the same load
  return { reply: `${head}\n${note}${f.reply}`, ops: f.ops };
}

export { LEDGER_DEFAULTS };
