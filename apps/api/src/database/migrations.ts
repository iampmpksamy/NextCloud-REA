export interface Migration {
  id: number;
  name: string;
  up: string;
  down: string;
}

/**
 * The only definition of the metadata schema. Applied in order, each in its own transaction.
 * Never edit a migration that has been released: add a new one.
 */
export const MIGRATIONS: readonly Migration[] = [
  {
    id: 1,
    name: 'baseline_v0_1_0',
    // Idempotent, so a database created by v0.1.0 is adopted without changes.
    up: `
CREATE TABLE IF NOT EXISTS server_connections (
  normalized_origin TEXT PRIMARY KEY,
  product_name TEXT NOT NULL,
  server_version TEXT NOT NULL,
  allow_private_lan BOOLEAN NOT NULL DEFAULT FALSE,
  last_checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pending_login_flows (
  flow_id TEXT PRIMARY KEY,
  server_url TEXT NOT NULL,
  login_url TEXT NOT NULL,
  poll_endpoint TEXT NOT NULL,
  poll_token TEXT NOT NULL,
  allow_private_lan BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS cloud_sessions (
  session_id TEXT PRIMARY KEY,
  server_url TEXT NOT NULL,
  server_product_name TEXT NOT NULL,
  server_version TEXT NOT NULL,
  user_id TEXT NOT NULL,
  login_name TEXT NOT NULL,
  display_name TEXT NOT NULL,
  email TEXT,
  quota_used_bytes BIGINT,
  quota_total_bytes BIGINT,
  auth_method TEXT NOT NULL,
  encrypted_secret TEXT NOT NULL,
  capabilities_json JSONB,
  allow_private_lan BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS user_preferences (
  user_scope_key TEXT PRIMARY KEY,
  theme TEXT NOT NULL DEFAULT 'system',
  density TEXT NOT NULL DEFAULT 'comfortable',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS diagnostic_events (
  id TEXT PRIMARY KEY,
  user_scope_key TEXT NOT NULL,
  event_type TEXT NOT NULL,
  target_origin TEXT NOT NULL,
  status_code INTEGER,
  latency_ms INTEGER NOT NULL,
  ok BOOLEAN NOT NULL,
  summary TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_cloud_sessions_auth_method') THEN
    ALTER TABLE cloud_sessions ADD CONSTRAINT chk_cloud_sessions_auth_method CHECK (auth_method IN ('login_flow_v2', 'app_password', 'basic'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_cloud_sessions_expiry') THEN
    ALTER TABLE cloud_sessions ADD CONSTRAINT chk_cloud_sessions_expiry CHECK (expires_at > created_at);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_user_preferences_theme') THEN
    ALTER TABLE user_preferences ADD CONSTRAINT chk_user_preferences_theme CHECK (theme IN ('light', 'dark', 'system'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_user_preferences_density') THEN
    ALTER TABLE user_preferences ADD CONSTRAINT chk_user_preferences_density CHECK (density IN ('comfortable', 'compact'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_diagnostic_events_latency') THEN
    ALTER TABLE diagnostic_events ADD CONSTRAINT chk_diagnostic_events_latency CHECK (latency_ms >= 0);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_cloud_sessions_expires_at ON cloud_sessions (expires_at);
CREATE INDEX IF NOT EXISTS idx_diagnostic_events_scope_created ON diagnostic_events (user_scope_key, created_at DESC);
`,
    down: `
DROP TABLE IF EXISTS diagnostic_events;
DROP TABLE IF EXISTS user_preferences;
DROP TABLE IF EXISTS cloud_sessions;
DROP TABLE IF EXISTS pending_login_flows;
DROP TABLE IF EXISTS server_connections;
`
  },
  {
    id: 2,
    name: 'session_hardening',
    // Session tokens become SHA-256 hashes in place, so nobody has to sign in again.
    // Sessions opened with an ordinary account password are ended and their secret erased.
    up: `
ALTER TABLE cloud_sessions RENAME COLUMN session_id TO session_hash;
UPDATE cloud_sessions SET session_hash = encode(sha256(convert_to(session_hash, 'UTF8')), 'hex');
ALTER TABLE cloud_sessions ALTER COLUMN encrypted_secret DROP NOT NULL;
ALTER TABLE cloud_sessions ADD COLUMN revocation_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE cloud_sessions ADD COLUMN next_revocation_at TIMESTAMPTZ;
UPDATE cloud_sessions SET encrypted_secret = NULL WHERE revoked_at IS NOT NULL;
DELETE FROM cloud_sessions WHERE auth_method = 'basic';
ALTER TABLE cloud_sessions DROP CONSTRAINT IF EXISTS chk_cloud_sessions_auth_method;
ALTER TABLE cloud_sessions ADD CONSTRAINT chk_cloud_sessions_auth_method CHECK (auth_method IN ('login_flow_v2', 'app_password'));
ALTER TABLE cloud_sessions ADD CONSTRAINT chk_cloud_sessions_hash CHECK (session_hash ~ '^[0-9a-f]{64}$');
ALTER TABLE cloud_sessions ADD CONSTRAINT chk_cloud_sessions_live_secret CHECK (encrypted_secret IS NOT NULL OR revoked_at IS NOT NULL);
CREATE INDEX idx_cloud_sessions_revocation ON cloud_sessions (next_revocation_at) WHERE encrypted_secret IS NOT NULL;
DELETE FROM pending_login_flows;
ALTER TABLE pending_login_flows RENAME COLUMN poll_token TO encrypted_poll_token;
`,
    // Hashes cannot be turned back into tokens, so going back signs everyone out.
    down: `
DELETE FROM pending_login_flows;
ALTER TABLE pending_login_flows RENAME COLUMN encrypted_poll_token TO poll_token;
DELETE FROM cloud_sessions;
DROP INDEX IF EXISTS idx_cloud_sessions_revocation;
ALTER TABLE cloud_sessions DROP CONSTRAINT chk_cloud_sessions_live_secret;
ALTER TABLE cloud_sessions DROP CONSTRAINT chk_cloud_sessions_hash;
ALTER TABLE cloud_sessions DROP CONSTRAINT chk_cloud_sessions_auth_method;
ALTER TABLE cloud_sessions ADD CONSTRAINT chk_cloud_sessions_auth_method CHECK (auth_method IN ('login_flow_v2', 'app_password', 'basic'));
ALTER TABLE cloud_sessions DROP COLUMN next_revocation_at;
ALTER TABLE cloud_sessions DROP COLUMN revocation_attempts;
ALTER TABLE cloud_sessions ALTER COLUMN encrypted_secret SET NOT NULL;
ALTER TABLE cloud_sessions RENAME COLUMN session_hash TO session_id;
`
  },
  {
    id: 3,
    name: 'accounts_and_devices',
    // A signed-in browser and a signed-in device are the same record: one token, one app password.
    up: `
ALTER TABLE cloud_sessions ADD COLUMN id UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE;
ALTER TABLE cloud_sessions ADD COLUMN device_kind TEXT NOT NULL DEFAULT 'web';
ALTER TABLE cloud_sessions ADD COLUMN device_name TEXT NOT NULL DEFAULT 'Browser';
ALTER TABLE cloud_sessions ADD COLUMN browser_hash TEXT;
ALTER TABLE cloud_sessions ADD COLUMN last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
UPDATE cloud_sessions SET last_seen_at = created_at;
ALTER TABLE cloud_sessions ADD CONSTRAINT chk_cloud_sessions_device_kind CHECK (device_kind IN ('web', 'windows', 'linux', 'macos', 'android', 'ios'));
CREATE INDEX idx_cloud_sessions_account ON cloud_sessions (server_url, user_id);
CREATE INDEX idx_cloud_sessions_browser ON cloud_sessions (browser_hash) WHERE browser_hash IS NOT NULL;
ALTER TABLE pending_login_flows ADD COLUMN device_kind TEXT;
ALTER TABLE pending_login_flows ADD COLUMN device_name TEXT;
`,
    // The older version knows no devices. They are ended here, so it still revokes their app passwords.
    down: `
UPDATE cloud_sessions SET revoked_at = COALESCE(revoked_at, NOW()) WHERE device_kind <> 'web';
DELETE FROM pending_login_flows WHERE device_kind IS NOT NULL;
ALTER TABLE pending_login_flows DROP COLUMN device_name;
ALTER TABLE pending_login_flows DROP COLUMN device_kind;
DROP INDEX idx_cloud_sessions_browser;
DROP INDEX idx_cloud_sessions_account;
ALTER TABLE cloud_sessions DROP CONSTRAINT chk_cloud_sessions_device_kind;
ALTER TABLE cloud_sessions DROP COLUMN last_seen_at;
ALTER TABLE cloud_sessions DROP COLUMN browser_hash;
ALTER TABLE cloud_sessions DROP COLUMN device_name;
ALTER TABLE cloud_sessions DROP COLUMN device_kind;
ALTER TABLE cloud_sessions DROP COLUMN id;
`
  }
];
