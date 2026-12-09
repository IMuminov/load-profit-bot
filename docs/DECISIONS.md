# Decisions (deviations from the brief and judgment calls)

| Date | Phase | Decision | Why |
|---|---|---|---|
| 2026-12-09 | 2 | Imported `settings.mpg` is preserved (live bot default 8.5); the brief's 7.75 mpg fallback is the default for **new** databases only. | Reconciling migrated totals against the legacy bot requires the legacy value. Owner can run `/set mpg 7.75` after cutover. **Needs owner confirmation.** |
| 2026-12-09 | 2 | Reconciliation tolerance is 5¢ per load. | Ledger rows are integer cents per load; legacy math is float over the week. |
| 2026-12-09 | 2 | Imported open week start = day after the last ISO closed-week date, else earliest parsed delivery date, else import date. | Legacy open week has no start date. |
| 2026-12-09 | 2 | Importer refuses to run when D1 has live writes (processed updates, non-import loads/entries, bot revision > 0). | A re-run after cutover would delete new data. |
| 2026-12-09 | 3 | Company fee applies to freight revenue + adjustments. | Legacy has no adjustments; a detention payment is broker-paid, so the company share applies. |
| 2026-12-09 | 3 | An actual week-level fuel purchase makes **estimated** fuel in that week not count (shown as replaced). | Otherwise pump purchases plus the mileage fallback would double count. Load-allocated actuals only replace that load's estimate. |
| 2026-12-09 | 3 | Single `bot_state.revision` guards all Telegram writes; Finance API writes use per-record revisions. | One owner, one conversation: a global guard is simplest and correct. |
