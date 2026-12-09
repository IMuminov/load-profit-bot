-- Finance ledger. Money is integer US cents. Dates are ISO YYYY-MM-DD in the reporting timezone.
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);

-- One row: Telegram conversation state + the revision every Telegram write is guarded by.
CREATE TABLE bot_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL DEFAULT 0,
  current_week_id TEXT,
  pending_kind TEXT CHECK (pending_kind IN ('miles','rate')),
  pending_load_id TEXT,
  last_zip TEXT,
  last_token TEXT                -- set by each successful write; later statements in the batch are guarded on it
);

CREATE TABLE weeks (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('itemized','legacy_summary')),
  status TEXT NOT NULL CHECK (status IN ('open','closed')),
  start_date TEXT, end_date TEXT, timezone TEXT NOT NULL,
  days INTEGER NOT NULL DEFAULT 7, deposit_on INTEGER NOT NULL DEFAULT 1,
  settings_json TEXT,            -- cost settings used at closing
  legacy_json TEXT,              -- summary-only weeks: {loads, miles, gross_cents, net_cents, label}
  provenance TEXT, opened_at TEXT NOT NULL, closed_at TEXT, revision INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX weeks_dates ON weeks (kind, end_date, start_date);
CREATE UNIQUE INDEX weeks_one_open ON weeks (status) WHERE status = 'open';

CREATE TABLE loads (
  id TEXT PRIMARY KEY, week_id TEXT NOT NULL REFERENCES weeks(id), seq INTEGER NOT NULL,
  broker TEXT, load_ref TEXT,
  pu_zip TEXT, pu_address TEXT, pu_when TEXT, del_zip TEXT, del_address TEXT, del_when TEXT, delivery_date TEXT,
  rate_cents INTEGER, status TEXT NOT NULL CHECK (status IN ('rate_pending','booked','void')),
  loaded_miles REAL, deadhead_miles REAL, miles REAL, miles_source TEXT,
  source TEXT NOT NULL, source_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1, write_token TEXT
);
CREATE INDEX loads_week ON loads (week_id, seq);
CREATE INDEX loads_delivery ON loads (delivery_date);
CREATE UNIQUE INDEX loads_ref_week ON loads (week_id, load_ref) WHERE load_ref IS NOT NULL AND status <> 'void';

CREATE TABLE ledger_entries (
  id TEXT PRIMARY KEY, week_id TEXT NOT NULL REFERENCES weeks(id), load_id TEXT REFERENCES loads(id),
  category TEXT NOT NULL CHECK (category IN ('freight_revenue','adjustment','fuel','toll','company_fee','truck_mileage','fixed','other_expense','deposit')),
  amount_cents INTEGER NOT NULL, posting_date TEXT NOT NULL, description TEXT,
  status TEXT NOT NULL CHECK (status IN ('estimated','actual')),
  supersedes_id TEXT,            -- an actual that replaces an estimate
  source TEXT NOT NULL, source_id TEXT,
  voided_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, write_token TEXT
);
CREATE UNIQUE INDEX entries_manual_idem ON ledger_entries (source_id) WHERE source = 'manual' AND source_id IS NOT NULL;
CREATE INDEX entries_week ON ledger_entries (week_id, posting_date);
CREATE INDEX entries_load ON ledger_entries (load_id);
CREATE INDEX entries_date ON ledger_entries (posting_date, category);

CREATE TABLE fuel_estimates (
  id TEXT PRIMARY KEY, load_id TEXT NOT NULL REFERENCES loads(id), entry_id TEXT,
  route_ref TEXT, gallons REAL NOT NULL, price_milli INTEGER, price_source TEXT, price_date TEXT,
  cost_cents INTEGER, model_version TEXT NOT NULL, scenario_json TEXT NOT NULL, terrain_quality TEXT,
  approximate INTEGER NOT NULL DEFAULT 0, loaded_miles REAL, deadhead_miles REAL, created_at TEXT NOT NULL
);
CREATE INDEX fuel_load ON fuel_estimates (load_id, created_at);

CREATE TABLE revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, entity TEXT NOT NULL, entity_id TEXT NOT NULL, revision INTEGER NOT NULL,
  action TEXT NOT NULL, before_json TEXT, after_json TEXT, actor TEXT NOT NULL, source TEXT NOT NULL, at TEXT NOT NULL
);
CREATE INDEX revisions_entity ON revisions (entity, entity_id, id);

CREATE TABLE processed_updates (
  update_id INTEGER PRIMARY KEY, chat_id TEXT, reply_text TEXT, reply_sent INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);

CREATE TABLE import_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, source_hash TEXT NOT NULL, counts_json TEXT NOT NULL, at TEXT NOT NULL
);
