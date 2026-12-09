// One Telegram update -> at most one atomic D1 batch. Retries cannot duplicate a load or revenue.
import { ensureInitialized, loadContext, historyText } from "./repo.js";
import { planMessage } from "./planner.js";
import { toStatements } from "./ops.js";

export class ConflictError extends Error {}
const MAX_ATTEMPTS = 4;

const isDuplicate = (e) => /UNIQUE constraint failed: processed_updates|PRIMARY KEY/i.test(String(e && e.message));

async function replayIfProcessed(db, updateId, send) {
  const row = await db.prepare("SELECT * FROM processed_updates WHERE update_id = ?").bind(updateId).first();
  if (!row) return false;
  if (!row.reply_sent && row.reply_text) {
    await send(row.reply_text); // throws if Telegram fails, so the caller can ask Telegram to redeliver
    await db.prepare("UPDATE processed_updates SET reply_sent = 1 WHERE update_id = ?").bind(updateId).run();
  }
  return true;
}

/**
 * deps: { send(text), zipMiles?, now? }.  Returns {status: 'saved'|'read'|'duplicate'}.
 * Throws ConflictError (nothing saved, no success message) when concurrent writers keep winning.
 * A reply is only sent after the batch committed.
 */
export async function processUpdate(db, update, deps) {
  const msg = update.message;
  const updateId = update.update_id;
  const now = deps.now ?? Date.now();
  await ensureInitialized(db, now);
  if (updateId != null && (await replayIfProcessed(db, updateId, deps.send))) return { status: "duplicate" };

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const ctx = await loadContext(db, now);
    const plan = await planMessage(msg.text, ctx, { zipMiles: deps.zipMiles, history: (a) => historyText(db, a) },
      { updateId, replyToText: msg.reply_to_message && msg.reply_to_message.text });
    if (!plan.ops.length) { await deps.send(plan.reply); return { status: "read" }; }

    const meta = { token: crypto.randomUUID(), updateId, chatId: msg.chat.id, reply: plan.reply, source: `telegram:${updateId}`, at: new Date(now).toISOString() };
    let results;
    try {
      results = await db.batch(toStatements(plan.ops, ctx, meta).map((s) => db.prepare(s.sql).bind(...s.params)));
    } catch (e) {
      if (isDuplicate(e)) { await replayIfProcessed(db, updateId, deps.send); return { status: "duplicate" }; }
      throw e; // nothing was committed (D1 batches are atomic); the caller reports a failed save
    }
    if (results[0].meta.changes !== 1) continue; // someone else wrote first: every guarded statement was a no-op, re-plan
    await deps.send(plan.reply);
    await db.prepare("UPDATE processed_updates SET reply_sent = 1 WHERE update_id = ?").bind(updateId).run();
    return { status: "saved" };
  }
  throw new ConflictError("busy");
}
