# Load profit Telegram bot

Forward a broker load message to the bot. It reads the load number, zips and miles,
asks for the rate, and keeps the week's net profit (same math as the web calculator).
Runs free on a Cloudflare Worker. Data lives in one KV key (legacy writer) or in Cloudflare D1 (`WRITER=d1`), which also backs the
Finance page of Elevation Profile (`/api/finance`). See `docs/CUTOVER.md`, `docs/LIVE-DATA-FORMAT.md`, `docs/DECISIONS.md`.

## Deploy (about 10 minutes)

1. **Create the bot.** In Telegram open @BotFather, send `/newbot`, copy the token.
   Keep the token private. Do not paste it into chats.
2. **Cloudflare.** Free account at cloudflare.com, then in this folder:
   ```
   npm install -g wrangler
   wrangler login
   wrangler kv namespace create STATE
   ```
   Paste the printed `id` into `wrangler.toml`.
3. **Secrets** (each command asks you to type the value):
   ```
   wrangler secret put BOT_TOKEN
   wrangler secret put WEBHOOK_SECRET     # any long random string
   wrangler secret put ORS_KEY            # optional: openrouteservice.org free key, only for loads with no miles
   ```
4. `wrangler deploy` → it prints your URL, e.g. `https://load-profit-bot.<you>.workers.dev`.
5. **Connect Telegram to it** (put your token and secret in, run on your computer):
   ```
   curl "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook" \
     -d "url=https://load-profit-bot.<you>.workers.dev/webhook" \
     -d "secret_token=<WEBHOOK_SECRET>"
   ```
6. Message your bot anything. It replies with your chat id. Then:
   ```
   wrangler secret put ALLOWED_CHAT_ID     # paste that id
   wrangler deploy
   ```
   From now on only you can use the bot.

## Show the bot's data in Elevation Profile → Finance

### From a phone (no computer)
1. Elevation Profile → Finance → *Connect your Telegram bot* → **Create a token** (it is copied).
2. dash.cloudflare.com → Workers & Pages → `load-profit-bot` → Settings → Variables and Secrets → Add →
   type **Secret**, name `FINANCE_READ_TOKEN`, paste → Deploy.
3. Same page → Settings → Build → **Connect** → GitHub → repository `load-profit-bot`, branch
   `claude/laughing-mayer-l6uhqb` → Connect. Cloudflare builds and deploys it (Deployments tab).
4. Back in Finance, enter the Worker address (Settings → Domains & Routes, `…workers.dev`) and tap **Connect**.

### From a computer
1. `openssl rand -hex 32` and copy the result.
2. `npx wrangler secret put FINANCE_READ_TOKEN` and paste it.
3. `npx wrangler deploy`.
4. In Elevation Profile open Finance → *Connect your Telegram bot*, enter the Worker address
   (e.g. `https://load-profit-bot.<you>.workers.dev`) and the token.

The endpoint `GET /finance-read/state` is read-only, needs the token, and only allows browser requests from
`FINANCE_ALLOWED_ORIGINS` (wrangler.toml). Rotate the token by putting a new secret.

## Use

Forward a load, reply with the rate. `/help` lists everything:
`/week`, `/days 3`, `/deposit off`, `/rate`, `/miles`, `/remove`, `/newweek`, `/history`, `/set`, `/fixed`.

Closed-week summaries are retained without a fixed week limit. Use `/history` for
the most recent 10 weeks and `/history 2` for the next page. The bot stores text-derived
load fields and weekly totals in KV. It ignores attachments such as PDFs.

## Dev

`npm test` runs the parser/calculation tests plus the D1 importer, Telegram, Finance API and Worker tests (SQLite stands in for D1; no network).
A rate reply goes to the load you *reply to* (not just the newest one); `/rate N [LOAD]` also accepts a load number.
