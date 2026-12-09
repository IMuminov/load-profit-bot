#!/usr/bin/env node
// Usage: node scripts/import-kv.mjs <kv-export.json> [out.sql]
//   export first:  wrangler kv key get state --binding STATE --remote > kv-export.json   (keep it OUT of git)
//   apply:         wrangler d1 execute finance --remote --file out.sql
// Prints counts and the legacy-vs-ledger reconciliation. Exits 2 if the open week does not reconcile.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { planImport, renderSql } from "../src/ledger/importer.js";

const [file, out = "import.sql"] = process.argv.slice(2);
if (!file) { console.error("usage: import-kv.mjs <kv-export.json> [out.sql]"); process.exit(1); }
const raw = readFileSync(file, "utf8");
const plan = planImport(JSON.parse(raw), { sourceHash: createHash("sha256").update(raw).digest("hex") });
writeFileSync(out, renderSql(plan.sql));
console.log(JSON.stringify({ counts: plan.counts, reconciliation: plan.reconciliation }, null, 2));
const d = plan.reconciliation.open_week.net_diff_cents;
if (Math.abs(d) > plan.reconciliation.tolerance_cents) { console.error(`OPEN WEEK DOES NOT RECONCILE (diff ${d}¢)`); process.exit(2); }
console.log(`wrote ${out} (${plan.sql.length} statements). Apply with: wrangler d1 execute finance --remote --file ${out}`);
