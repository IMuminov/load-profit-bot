# Load profit Telegram bot

Forward a broker load message to the bot. It reads the load number, zips and miles,
asks for the rate, and keeps the week's net profit (same math as the web calculator).
Weeks run Monday–Sunday by themselves. Runs free on a Cloudflare Worker. Data lives in one KV key; Cloudflare D1
(`WRITER=d1`, not ready yet, see Dev) will later back the Finance page of Elevation Profile (`/api/finance`). See `docs/CUTOVER.md`, `docs/LIVE-DATA-FORMAT.md`, `docs/DECISIONS.md`.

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

Forward a load, reply with the rate. Everything else is buttons:
📊 Week, 💰 Profit, 🗓 Month, 📈 Totals, and ⚙️ Settings — fixed costs (change, add,
remove, "by days worked" on/off), MPG, fuel price, company share, truck mileage,
deposit, which date decides the week, home zip. Tap − / + or "✏️ Type" a value.

The bot registers no command list, so Telegram shows no "Menu" button. Typed
commands (`/help` lists them) still work for anyone who wants them.

Every week is kept (no week limit). `/history` lists the 10 most recent weeks, `/history 2` the next page.
Forward a rate confirmation PDF and the bot reads the rate from it. Data lives in one KV key.

## Dev

`npm test` runs the bot's parser/calculation/button tests, the original bot's tests (`test-legacy.mjs`), and the D1 importer,
Telegram, Finance API and Worker tests (SQLite stands in for D1; no network).

`src/bot.js` is the live bot (calendar weeks, buttons, PDF rates; merged from the `weekly-net` repository).
`src/ledger/legacy-bot.js` is the original one-open-week bot, kept because the D1 ledger, its importer and its tests follow
it. **Keep `WRITER = "kv"`** until the ledger is ported to calendar weeks; `docs/CUTOVER.md` must not be run before that.

## Free-plan limits

Cloudflare's free plan allows 1,000 storage (KV) writes a day (reset 00:00 UTC).
The bot writes nothing while idle. Messages arrive by webhook (instantly; set up
by the Worker itself every minute from `PUBLIC_URL` and the `WEBHOOK_SECRET`
secret), and each costs 1 write; a PDF 2 more. If the webhook can't be used the
bot polls every minute instead (slower, 2 writes a message).

## Moving from weekly-net

Until now the full-featured bot ran as a separate Worker, `weekly-net`, with its own KV storage. Its data does
**not** move by itself. Do this once, in order:

1. **Back up both.** Cloudflare dashboard → Storage & Databases → KV. Open the `weekly-net` namespace
   (id `e4771b15e4af43d48f4ec67be61a2d12`) and the `load-profit-bot` one; copy the value of the key `state` from each
   into a safe place (not this repository). From a computer:
   `npx wrangler kv key get state --namespace-id <id> --remote > state-<name>.json`.
2. **Stop weekly-net.** Workers & Pages → `weekly-net` → Settings → Triggers: delete the every-minute cron (or delete the
   Worker). If both Workers run with the same bot token, each sets Telegram's webhook to itself every minute.
3. **Copy the data.** In the `load-profit-bot` namespace, set key `state` to weekly-net's value (and `owner`, if
   weekly-net has one; otherwise the first person to message the bot becomes its owner, or set `ALLOWED_CHAT_ID`).
   From a computer: `npx wrangler kv key put state --namespace-id <load-profit-bot id> --remote --path state-weekly-net.json`.
4. **Secrets.** On `load-profit-bot`: `BOT_TOKEN` (the bot you use), `WEBHOOK_SECRET`, optionally `ORS_KEY`,
   `FINANCE_READ_TOKEN`. Deploy. Within a minute the Worker points Telegram at itself; `/status` shows it.
5. Check in Telegram: 📊 Week, 📈 Totals and `/history` show what weekly-net showed.

If `load-profit-bot`'s own KV already had weeks in the original format, they are kept: the bot converts them on first
use (closed weeks stay as totals in `/history`; open-week loads are filed by pickup date).
