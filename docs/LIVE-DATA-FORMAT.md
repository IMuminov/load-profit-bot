# Live data format (Workers KV, binding `STATE`, key `state`)

> **Superseded for the live bot (2026-12-09).** Since the weekly-net merge the bot stores
> `{ settings (+ tz, weekby), weeks: { "<Monday>": { start, days, depositOn, loads: [Load + key, date] } }, history,
> lastWeek, lastLoad, pending, pendingRates, pendingSet, seen, undo, lastZip, trash, kbMsg }`; see `normalize` in `src/bot.js`.
> Below is the original format, which the D1 importer still reads and the bot converts on first use.

Inspected from `src/bot.js` (`newState`/`normalize`), `src/calc.js`, `src/parse.js`, `src/worker.js` at commit 91b4cc9.
One JSON document holds everything. Fixtures with sanitized sample values live in `fixtures/`.

```
state = {
  settings: { mpg, fuel, share, rate, dep, cap, paid, home, fixed: [[name, amount, prorate 0|1], ...] },
  week:     { days (1-7), depositOn (bool), loads: [Load] },       // the single OPEN week
  history:  [{ date: "YYYY-MM-DD", loads, miles, gross, net }],     // CLOSED weeks, oldest first, summary only
  pending:  null | "miles" | "rate",                                // what the next plain number answers
  lastZip:  string | null                                           // last delivery ZIP, used for deadhead
}
Load = { loadNo, broker, miles, rate, from (PU zip), to (DEL zip), pu (raw text), del (raw text) }
```

## Facts that shape the migration

| Fact | Consequence |
|---|---|
| Closed weeks keep only `date` (UTC close date), `loads`, `miles`, `gross`, `net`. Per-load data, days, deposit flag and the cost settings used are **gone**. | Import as `legacy_summary` weeks. Never invent loads or expenses. Start date unknown; `date` is the end date. |
| `pending` carries no load id: a plain number applies to `week.loads.at(-1)`. | Importer resolves it to that load's stable id; the new bot stores `pending_load_id`, so a rate reply updates the *original* load even if another load was forwarded since. |
| `pu`/`del` hold only the raw date text (`12-06-2026 asap`, `12-06-2026 18:30`); addresses are discarded, only ZIPs remain. | Delivery date is parsed when it matches `MM-DD-YYYY`; otherwise null. |
| `rate: null` is counted as `$0` by `calcWeek` (gross). | The ledger shows "Rate pending" and keeps the load out of revenue until a rate exists; the legacy math is still reproducible for reconciliation. |
| Deadhead is not stored per load (only folded into `miles`). | `miles` is imported as total miles; loaded/deadhead stay null. |
| `/newweek` adds the deposit charged to `settings.paid`. | `settings.paid` is imported as is; the new close does the same. |
| No update ids are recorded; Telegram retries are not deduplicated. | D1 stores `update_id` in `processed_updates`. |
| Whole state is read-modify-write with no revision. | D1 writes are batched with a revision guard. |

## Money rules (`calcWeek`)

`gross` = sum of rates (null = 0); `share` = gross × share%; `truck` = miles × rate/mi; `fuel` = miles ÷ mpg × fuel $/gal;
`deposit` = depositOn ? min(dep, max(0, cap − paid)) : 0; `fixed` = Σ amount × (prorate ? days/7 : 1);
`net` = gross − share − truck − fuel − deposit − fixed. The ledger labels this **Net after deductions**.

## Baseline totals (`fixtures/baseline.json`, regenerate with `node scripts/baseline.mjs`)

| Fixture | Loads | Gross | Costs | Net |
|---|---|---|---|---|
| open-week (5 days) | 2 | 3,500.00 | 2,899.87 | **600.13** |
| pending-rate (7 days) | 1 | 0.00 | 1,287.53 | **-1,287.53** (rate pending) |
| closed-weeks (3 summaries) | 5 | 9,100.00 | – | **1,170.65** |

Migration reconciliation compares these per-component, per-week (tolerance: 1¢ per component, i.e. ≤ 5¢ on net, because
the ledger stores integer cents and the legacy math uses floats).

## Open items needing the owner's real export (not in the repo)
- The live `mpg`/`fuel`/`share` values (defaults in code: 8.5 / 4.3 / 12). The brief's 7.75 fallback MPG is applied only to new
  databases; an imported value is preserved so legacy totals reconcile (see DECISIONS).
- Whether any closed-week `date` is a non-ISO string (a test uses `"week 1"`); the importer keeps unparseable dates as labels.
