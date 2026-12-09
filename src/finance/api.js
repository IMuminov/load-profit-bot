// /api/finance/*  — same-origin JSON API behind Cloudflare Access. Reads and writes use src/ledger rules.
import { verifyAccess } from "./auth.js";
import { ApiError, json, errorResponse, clampInt, readJson, SECURITY_HEADERS } from "./http.js";
import { resolvePeriod, gather, periodSummary, decorateLoads, filterEntries, sortEntries, page, rangePeriod, loadDetail } from "./queries.js";
import { createExpense, patchEntry, voidEntry, saveFuelEstimate, CREATE_CATEGORIES } from "./writes.js";
import { toCsv } from "./csv.js";
import { settingsFromRows } from "../ledger/settings.js";
import { CATEGORIES } from "../ledger/aggregate.js";
import { ensureInitialized } from "../ledger/repo.js";

const PREFIX = "/api/finance/";

/** Which hostname is allowed to reach the API. Anything else (workers.dev, custom aliases) gets 404, before any auth work. */
export function isFinanceHost(req, env) {
  return Boolean(env.FINANCE_HOST) && new URL(req.url).hostname.toLowerCase() === env.FINANCE_HOST.toLowerCase();
}

async function periodFrom(db, S, url, now) {
  const q = url.searchParams;
  if (q.get("from") || q.get("to")) return rangePeriod(q.get("from"), q.get("to"));
  return resolvePeriod(db, S, { kind: q.get("kind") || "week", anchor: q.get("anchor"), now });
}

function filtersFrom(q) {
  const category = q.get("category");
  if (category && !CATEGORIES.includes(category)) throw new ApiError(400, "bad_request", "unknown category");
  const group = q.get("group");
  if (group && !["revenue", "expenses", "deposits"].includes(group)) throw new ApiError(400, "bad_request", "unknown group");
  const status = q.get("status");
  if (status && !["estimated", "actual"].includes(status)) throw new ApiError(400, "bad_request", "status must be estimated or actual");
  const search = q.get("q");
  if (search && search.length > 80) throw new ApiError(400, "bad_request", "q too long");
  return { category, group, status, q: search, counted: q.get("counted") == null ? null : q.get("counted") === "1" };
}

async function route(req, env, now, actor) {
  const db = env.DB;
  const url = new URL(req.url);
  const path = url.pathname.slice(PREFIX.length).replace(/\/+$/, "");
  const q = url.searchParams;
  const m = req.method;
  await ensureInitialized(db, now);
  const S = settingsFromRows((await db.prepare("SELECT key, value FROM settings").all()).results);

  if (m !== "GET") { // CSRF: a browser must send same-origin, JSON
    const origin = req.headers.get("Origin");
    if (origin && origin !== url.origin) throw new ApiError(403, "forbidden", "Cross-origin request refused");
  }

  if (m === "GET" && path === "period") return json(await periodFrom(db, S, url, now));
  if (m === "GET" && path === "summary") return json(await periodSummary(db, S, await periodFrom(db, S, url, now), now));

  if (m === "GET" && path === "loads") {
    const period = await periodFrom(db, S, url, now);
    const g = await gather(db, S, period, now);
    let loads = decorateLoads(g.loads, g.entries);
    const st = q.get("status");
    if (st === "pending") loads = loads.filter((l) => l.pending.length);
    const search = (q.get("q") || "").toLowerCase();
    if (search) loads = loads.filter((l) => [l.load_ref, l.broker, l.pu_zip, l.del_zip].some((x) => String(x || "").toLowerCase().includes(search)));
    loads.sort((a, b) => ((a.delivery_date || "9") < (b.delivery_date || "9") ? -1 : 1));
    return json({ period, ...page(loads, q.get("cursor"), clampInt(q.get("limit"), 50, 1, 100)) });
  }
  const loadMatch = path.match(/^loads\/([^/]+)(\/fuel-estimate)?$/);
  if (loadMatch && m === "GET" && !loadMatch[2]) return json(await loadDetail(db, S, decodeURIComponent(loadMatch[1]), now));
  if (loadMatch && m === "PUT" && loadMatch[2]) return json(await saveFuelEstimate(db, decodeURIComponent(loadMatch[1]), await readJson(req), actor, now, S));

  if (m === "GET" && (path === "transactions" || path === "export.csv")) {
    const period = await periodFrom(db, S, url, now);
    const g = await gather(db, S, period, now);
    const items = sortEntries(filterEntries(g.entries, filtersFrom(q)));
    if (path === "transactions") return json({ period, ...page(items.map(publicEntry), q.get("cursor"), clampInt(q.get("limit"), 50, 1, 100)) });
    const csv = toCsv(
      ["posting_date", "week_start", "week_end", "category", "status", "counted", "amount_usd", "description", "load_ref", "broker", "source", "note"],
      items.map((e) => [e.posting_date, e.week_start, e.week_end, e.category, e.status, e.counted ? "yes" : "no", e.amount_cents / 100, e.description, e.load_ref, e.broker, e.source, e.why]));
    const name = `finance-${period.start}_${period.end || period.today}.csv`;
    return new Response(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, ...SECURITY_HEADERS } });
  }

  if (m === "POST" && path === "expenses") return json(await createExpense(db, await readJson(req), actor, now, S), 201);
  const ent = path.match(/^expenses\/([^/]+)(\/void)?$/);
  if (ent && m === "PATCH" && !ent[2]) return json({ entry: await patchEntry(db, decodeURIComponent(ent[1]), await readJson(req), actor, now) });
  if (ent && m === "POST" && ent[2]) return json({ entry: await voidEntry(db, decodeURIComponent(ent[1]), await readJson(req), actor, now) });
  if (m === "GET" && path === "meta") return json({ categories: CATEGORIES, create_categories: CREATE_CATEGORIES, timezone: S.timezone, defaults: { fuel_price: S.fuel, fallback_mpg: S.mpg } });
  throw new ApiError(404, "not_found", "No such endpoint");
}

const publicEntry = ({ derived, ...e }) => ({ ...e, derived: Boolean(derived) }); // eslint-disable-line no-unused-vars

/** Entry point from the Worker. Order: hostname -> Access JWT -> route. Errors never leak internals. */
export async function handleFinance(req, env, { now = Date.now(), verify = verifyAccess } = {}) {
  const url = new URL(req.url);
  if (!url.pathname.startsWith(PREFIX)) return null;
  if (!isFinanceHost(req, env)) return json({ error: "not_found", message: "Not found" }, 404);
  try {
    const auth = await verify(req, env);
    if (!auth.ok) return json({ error: "unauthorized", message: "Sign in with Cloudflare Access" }, 401);
    return await route(req, env, now, auth.email);
  } catch (e) {
    if (!(e instanceof ApiError)) console.error("finance api", e && e.message);
    return errorResponse(e);
  }
}
