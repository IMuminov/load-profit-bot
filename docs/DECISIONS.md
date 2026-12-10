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
| 2026-12-09 | 3 | Telegram writes: one D1 batch = revision bump (sets a per-attempt token) + dedup marker + data, every later statement guarded on that token; a duplicate `update_id` violates the marker's primary key and rolls the batch back. | A revision-only guard let a concurrent loser slip through (found by test); the token ties guarded statements to *this* attempt's bump. |
| 2026-12-09 | 3 | Reply text is stored with the marker and sent only after commit; if Telegram send fails the Worker returns 500, Telegram redelivers and the stored reply is re-sent. | A failed save never yields a success message; a failed send never duplicates data. |
| 2026-12-09 | 3 | A rate/miles reply resolves the load from Telegram's reply-to text (`Load <ref>`), else the load the bot last asked about; the ask names the load. | Brief: a rate reply must update the original load. |
| 2026-12-09 | 3 | `WRITER` = `kv` \| `paused` \| `d1` switch in the Worker. | Gives the cutover a pause window and one primary writer. |
| 2026-12-09 | 3 | Open-week fixed costs/deposit are derived (estimated) at read time and materialized at `/newweek`; a new empty week therefore shows its own fixed costs, as the legacy `/week` does. | Same numbers as the legacy bot; no stored rows to drift when `/set` changes. |
| 2026-12-09 | 3 | Finance API write endpoints use per-record revisions (`write_token` guard) and answer 409 with the current record; manual expenses take an idempotency key. | Brief: auditable edits and clear conflicts; safe double-submit. |
| 2026-12-09 | 3 | Frontend assets are served by the Worker (`run_worker_first`) and only on `FINANCE_HOST`. | Keeps the owner-only hostname the single door; `workers.dev` returns the inert "ok". |

### 2026-12-09 — Read-only state endpoint for Elevation Profile
`GET /finance-read/state` returns the stored KV state to the Finance page.
Bearer token `FINANCE_READ_TOKEN` (≥ 32 chars, constant-time compare), CORS limited to
`FINANCE_ALLOWED_ORIGINS`, `Cache-Control: no-store`, GET/OPTIONS only. Interim until Cloudflare Access is set up;
the token lives on the owner's device, not in any repo or bundle.

### 2026-12-09 — Merged the weekly-net bot (calendar weeks, buttons, PDF rates)
The owner's day-to-day bot was the separate `weekly-net` repository/Worker. Its history is merged here and `src/bot.js`
is now that bot. Judgment calls:
- **Data shape** is weekly-net's: every calendar week (Mon–Sun) in `weeks`, keyed by its Monday. The original
  `history` (closed-week totals) is **kept** (weekly-net deleted it on load) and shown by `/history`.
- **No week limit**: weekly-net kept 60 weeks; the owner's 2026-12-09 change here retained all closed weeks, so nothing is pruned.
- **Original-format data** (one open week, no dates) is converted on first use: each load goes to the week of its
  pickup (else delivery) date, or the week after the last closed one; that week takes the old `days`/`depositOn`.
- **`/history [page]`**: calendar weeks with loads plus the old totals, newest first, 10 per page (both bots' versions combined).
- **Finance page feed** (`/finance-read/state`) sends the page's existing one-open-week shape (`src/finance/legacyView.js`):
  weeks before the current one become closed totals, the current and later weeks the open week. The page needs no change.
- **D1 ledger not ported.** `src/ledger/*` and its importer follow the original bot, kept as `src/ledger/legacy-bot.js`.
  `WRITER` must stay `kv`; with `d1` only typed text reaches the ledger (no buttons, no PDFs). Porting it is the next step
  before any cutover.
- **Owner lock** is weekly-net's: `ALLOWED_CHAT_ID` if set, else the first chat that writes (stored in KV `owner`).
- **Worker and storage** (corrected the same day): the Cloudflare Worker running this repository is the existing
  `weekly-net` one, so `wrangler.toml` uses that name (builds fail otherwise) and binds its KV namespace by id; no data is copied.

### 2026-12-09 — /website: the bot makes the Finance read token itself
The dashboard secret `FINANCE_READ_TOKEN` never reached the running Worker (its /status kept saying "not set").
Now the owner sends /website in Telegram: the bot creates a 48-hex token, stores it in KV (`finance_link_token`,
one write), and replies with `https://imuminov.github.io/Elevation-profile/#bot=<address>&token=<token>`. The read
endpoint accepts that token or the old secret. Each /website replaces the token (revokes older links). Only the
owner chat gets a link. The token is in the Telegram message too, for pasting into the home-screen app.

### 2026-12-10 — Finance read removed from this bot
The read token (FINANCE_READ_TOKEN, /website, GET /finance-read/state, legacyView) is gone. Elevation Profile →
Finance now reads the new bot `IMuminov/load-board-bot`, which checks a Telegram login instead of a token. This bot
keeps handling Telegram until the owner switches over.
