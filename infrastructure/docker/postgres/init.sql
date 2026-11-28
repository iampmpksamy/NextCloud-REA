-- 6DAiNAS Cloud Application Metadata Schema (Milestone 01)
-- Stores ONLY 6DAiNAS metadata; Nextcloud remains sole authoritative file storage (ADR-004).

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
