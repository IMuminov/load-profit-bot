# Load profit Telegram bot

Forward a broker load message to the bot. It reads the load number, zips and miles,
asks for the rate, and keeps the week's net profit (same math as the web calculator).
Runs free on a Cloudflare Worker; data lives in one KV key.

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

## Use

Forward a load, reply with the rate. Everything else is buttons:
📊 Week, 💰 Profit, 🗓 Month, 📈 Totals, and ⚙️ Settings — fixed costs (change, add,
remove, "by days worked" on/off), MPG, fuel price, company share, truck mileage,
deposit, which date decides the week, home zip. Tap − / + or "✏️ Type" a value.

The bot registers no command list, so Telegram shows no "Menu" button. Typed
commands (`/help` lists them) still work for anyone who wants them.

## Dev

`npm test` runs the parser and calculation tests (no network).

## Free-plan limits

Cloudflare's free plan allows 1,000 storage (KV) writes a day (reset 00:00 UTC).
The bot writes nothing while idle. Messages arrive by webhook (instantly; set up
by the Worker itself every minute from `PUBLIC_URL` and the `WEBHOOK_SECRET`
secret), and each costs 1 write; a PDF 2 more. If the webhook can't be used the
bot polls every minute instead (slower, 2 writes a message).
