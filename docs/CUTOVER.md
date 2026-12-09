# Finance: setup, staging, production cutover, rollback

> **Do not run the cutover yet (2026-12-09).** The live bot now stores calendar weeks (merged from weekly-net), but the
> D1 ledger, its importer and this runbook still follow the original one-open-week bot (`src/ledger/legacy-bot.js`).
> Port the ledger first; see docs/DECISIONS.md.

Nothing here has been run against a real Cloudflare account yet; every step needs the owner's Cloudflare and Telegram access.
Tests (`npm test`) exercise the same SQL on SQLite and the Worker with stubbed Telegram.

## 1. Staging (sanitized data, separate bot)
1. `wrangler d1 create finance-staging`; put the id in a staging copy of `wrangler.toml` (`wrangler deploy --env staging` or a second config).
2. `wrangler d1 migrations apply finance-staging --remote`.
3. New BotFather bot + `BOT_TOKEN`, `WEBHOOK_SECRET`, `ALLOWED_CHAT_ID` secrets for staging; `WRITER = "d1"`.
4. `node scripts/import-kv.mjs fixtures/state-open-week.json import.sql && wrangler d1 execute finance-staging --remote --file import.sql`.
5. Build the UI (`cd ../Elevation-profile && npm run build`), `npm run build:site`, deploy.
6. Cloudflare Zero Trust → Access → Add application (self-hosted) for the owner hostname `FINANCE_HOST`; policy: allow only your email.
   Set `FINANCE_HOST`, `ACCESS_TEAM_DOMAIN` (`<team>.cloudflareaccess.com`), `ACCESS_AUD` (application AUD tag), `OWNER_EMAIL`.
   The Worker verifies the signed `Cf-Access-Jwt-Assertion` itself and answers 404 on any other hostname (`workers.dev` included).
   Disable the `workers.dev` route and preview URLs for the production Worker. `/webhook` keeps its `X-Telegram-Bot-Api-Secret-Token` check.
7. Smoke test: forward a load → open Finance → reply with the rate → numbers update; add an expense; export CSV.

## 2. Production cutover (one primary writer after this)
1. Deploy this version with `WRITER = "kv"` (legacy behaviour unchanged) and D1 migrated. Confirm `/status` shows `WRITER: kv (D1 bound)`.
2. **Pause writes:** set `WRITER = "paused"`, deploy. The bot answers "Nothing was saved, send again shortly".
3. **Final export** (keep out of git): `wrangler kv key get state --binding STATE --remote > kv-export.json`; keep an owner-controlled copy.
4. `node scripts/import-kv.mjs kv-export.json import.sql` — prints counts and the legacy-vs-ledger reconciliation; exits 2 if the open week
   is off by more than 5¢ per load. Review: closed weeks / loads / rate-pending loads / settings counts against `/history` and `/week` in Telegram.
5. `wrangler d1 execute finance --remote --file import.sql`. The importer is repeatable, and refuses to run once D1 holds live writes.
6. Compare: `/week` totals in Telegram (still the old bot until step 7) vs Finance → Week. Differences >5¢ per load: stop, stay paused.
7. **Switch writes:** `WRITER = "d1"`, deploy, then `/week` from Telegram. Un-pause is the same deploy.
8. Leave the KV namespace untouched as the pre-cutover backup. Do not write to both.

Open owner decisions: live `mpg` (imported as-is, brief says 7.75 → `/set mpg 7.75` after cutover if wanted); week-boundary dates for the open
week (derived: day after last ISO close date).

## 3. Rollback (preserving new D1 writes first)
1. Set `WRITER = "paused"` to stop new writes.
2. Back up D1: `wrangler d1 export finance --remote --output d1-backup.sql` (owner-controlled; contains financial data, keep out of git).
   Also download per-month CSVs from Finance (Export CSV) for a readable copy.
3. Set `WRITER = "kv"` and deploy. KV still holds the state as of step 3 of the cutover; anything entered since lives only in the D1 backup
   (re-enter by hand from the CSV, or keep D1 and fix forward — the importer will refuse to overwrite D1 while it has live writes).
4. Before trying cutover again: restore from backup or start a fresh D1 and re-import from a new export.

## Security notes
- No secrets in the repo; `site/` build output, `kv-export*.json`, `import*.sql` and `*.backup.sql` are git-ignored.
- API: Access JWT (RS256, issuer/audience/expiry/owner email) → host check first → prepared SQL only → `Cache-Control: no-store`,
  JSON-only writes, same-origin check, bounded ranges/limits, CSV formula-injection guard.
