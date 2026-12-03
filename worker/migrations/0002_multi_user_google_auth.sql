-- Macro-Sync D1 Migration 0002: Multi-User Google Sign-In & Per-User Data Isolation
-- Recreates data and OAuth tables with user_id partitioning and adds Google auth tables.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  google_sub TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  name TEXT,
  picture TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS device_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  device_name TEXT,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_device_tokens_user
  ON device_tokens (user_id);

CREATE TABLE IF NOT EXISTS mobile_auth_codes (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE TABLE IF NOT EXISTS google_oauth_states (
  state TEXT PRIMARY KEY,
  flow TEXT NOT NULL,
  next_url TEXT,
  code_challenge TEXT,
  device_name TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

DROP TABLE IF EXISTS nutrition_entries;
CREATE TABLE nutrition_entries (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT,
  name TEXT NOT NULL,
  meal_type TEXT,
  calories REAL NOT NULL,
  protein_g REAL NOT NULL,
  carbs_g REAL NOT NULL,
  fat_g REAL NOT NULL,
  fiber_g REAL DEFAULT 0,
  source_app TEXT,
  deleted INTEGER DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, id)
);

CREATE INDEX idx_nutrition_entries_user_date
  ON nutrition_entries (user_id, date, deleted);

DROP TABLE IF EXISTS weight_entries;
CREATE TABLE weight_entries (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  date TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  weight_kg REAL NOT NULL,
  source_app TEXT,
  deleted INTEGER DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, id)
);

CREATE INDEX idx_weight_entries_user_date
  ON weight_entries (user_id, date, deleted);

DROP TABLE IF EXISTS daily_targets;
CREATE TABLE daily_targets (
  user_id TEXT NOT NULL,
  day_of_week INTEGER NOT NULL,
  day_type TEXT,
  calories REAL NOT NULL,
  protein_g REAL NOT NULL,
  carbs_g REAL NOT NULL,
  fat_g REAL NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, day_of_week)
);

DROP TABLE IF EXISTS expenditure_history;
CREATE TABLE expenditure_history (
  user_id TEXT NOT NULL,
  date TEXT NOT NULL,
  expenditure_kcal REAL,
  trend_weight_kg REAL,
  scale_weight_kg REAL,
  goal_type TEXT,
  goal_rate_kg_per_week REAL,
  target_weight_kg REAL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, date)
);

DROP TABLE IF EXISTS pending_writes;
CREATE TABLE pending_writes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  hc_record_id TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_pending_writes_user_status
  ON pending_writes (user_id, status, created_at);

DROP TABLE IF EXISTS sync_meta;
CREATE TABLE sync_meta (
  user_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);

DROP TABLE IF EXISTS oauth_codes;
CREATE TABLE oauth_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  scope TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  code_challenge_method TEXT NOT NULL DEFAULT 'S256',
  resource TEXT,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_oauth_codes_client_user
  ON oauth_codes (client_id, user_id);

DROP TABLE IF EXISTS oauth_refresh_tokens;
CREATE TABLE oauth_refresh_tokens (
  token_hash TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  resource TEXT,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  replaced_by_hash TEXT,
  last_used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_oauth_refresh_tokens_family
  ON oauth_refresh_tokens (family_id);

CREATE INDEX idx_oauth_refresh_tokens_client_user
  ON oauth_refresh_tokens (client_id, user_id);

DROP TABLE IF EXISTS oauth_csrf_tokens;
CREATE TABLE oauth_csrf_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_oauth_csrf_tokens_user
  ON oauth_csrf_tokens (user_id);
