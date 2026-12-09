// A D1-compatible adapter over node:sqlite so the real SQL (constraints, partial indexes, batches) is tested.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";

export function createD1() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const f of readdirSync(new URL("../migrations/", import.meta.url)).sort()) db.exec(readFileSync(new URL("../migrations/" + f, import.meta.url), "utf8"));
  const run = (sql, params) => {
    const st = db.prepare(sql);
    if (/^\s*(SELECT|WITH|PRAGMA)/i.test(sql)) return { results: st.all(...params), meta: { changes: 0 } };
    const r = st.run(...params);
    return { results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  };
  const stmt = (sql, params = []) => ({
    sql, params,
    bind: (...p) => stmt(sql, p),
    first: async () => run(sql, params).results[0] ?? null,
    all: async () => run(sql, params),
    run: async () => run(sql, params),
  });
  return {
    raw: db,
    prepare: (sql) => stmt(sql),
    exec: async (sql) => db.exec(sql),
    async batch(stmts) { // atomic like D1: any failure rolls back the whole batch
      db.exec("BEGIN");
      try {
        const out = stmts.map((s) => run(s.sql, s.params));
        db.exec("COMMIT");
        return out;
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
  };
}
