export interface Migration {
  id: number;
  name: string;
  up: string;
  down: string;
}

/** Applied in order, each in its own transaction. Never edit a released one: add a new one. */
export const MIGRATIONS: readonly Migration[] = [
  {
    id: 1,
    name: 'own_server',
    up: `
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  password_hash TEXT NOT NULL,
  disabled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX users_username ON users (LOWER(username));

-- Every file belongs to a space: the personal one of somebody, or a workspace.
CREATE TABLE spaces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind TEXT NOT NULL CHECK (kind IN ('personal', 'business', 'family')),
  name TEXT NOT NULL,
  -- Set for personal spaces only
  person_id UUID UNIQUE REFERENCES users,
  created_by UUID REFERENCES users ON DELETE SET NULL,
  quota_bytes BIGINT CHECK (quota_bytes >= 0),
  -- Grows with every change to the files. Sync clients ask for everything after a number.
  revision BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((kind = 'personal') = (person_id IS NOT NULL))
);

-- The only thing that gives access to files. People have one for their personal space too.
CREATE TABLE memberships (
  space_id UUID NOT NULL REFERENCES spaces ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'member')),
  since TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (space_id, user_id)
);
CREATE INDEX memberships_user ON memberships (user_id);

CREATE TABLE sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  user_id UUID NOT NULL REFERENCES users ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('web', 'windows', 'linux', 'macos', 'android', 'ios')),
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);
CREATE INDEX sessions_expiry ON sessions (expires_at);

CREATE TABLE device_logins (
  poll_hash TEXT PRIMARY KEY,
  user_code TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('windows', 'linux', 'macos', 'android', 'ios')),
  name TEXT NOT NULL,
  approved_by UUID REFERENCES users ON DELETE CASCADE,
  -- Ends together with the browser that approved it
  approved_in UUID REFERENCES sessions ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE preferences (
  user_id UUID PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  theme TEXT NOT NULL CHECK (theme IN ('light', 'dark', 'system')),
  density TEXT NOT NULL CHECK (density IN ('comfortable', 'compact'))
);

CREATE TABLE audit_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  user_id UUID REFERENCES users ON DELETE SET NULL,
  action TEXT NOT NULL,
  target TEXT
);

-- One row per distinct content. The file lies in the data folder under its SHA-256.
CREATE TABLE blobs (
  hash TEXT PRIMARY KEY CHECK (hash ~ '^[0-9a-f]{64}$'),
  size BIGINT NOT NULL CHECK (size >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE nodes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id UUID NOT NULL REFERENCES spaces,
  parent_id UUID REFERENCES nodes,
  name TEXT NOT NULL,
  -- Lower case, because Windows and macOS clients cannot keep "A.txt" beside "a.txt".
  name_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('file', 'folder')),
  version_id UUID,
  revision BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  modified_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  trashed_at TIMESTAMPTZ,
  -- Deleted for good. The row stays, so that clients which were offline learn about it.
  purged_at TIMESTAMPTZ,
  CHECK (parent_id <> id),
  CHECK (kind = 'folder' OR version_id IS NOT NULL OR purged_at IS NOT NULL),
  CHECK (kind = 'file' OR version_id IS NULL)
);
CREATE UNIQUE INDEX nodes_name ON nodes (space_id, COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'), name_key)
  WHERE trashed_at IS NULL AND purged_at IS NULL;
CREATE INDEX nodes_parent ON nodes (parent_id);
CREATE INDEX nodes_revision ON nodes (space_id, revision);

CREATE TABLE versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id UUID NOT NULL REFERENCES nodes,
  blob_hash TEXT NOT NULL REFERENCES blobs,
  size BIGINT NOT NULL,
  mime_type TEXT NOT NULL,
  created_by UUID REFERENCES users ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX versions_node ON versions (node_id);
CREATE INDEX versions_blob ON versions (blob_hash);
ALTER TABLE nodes ADD CONSTRAINT nodes_version FOREIGN KEY (version_id) REFERENCES versions DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE uploads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users ON DELETE CASCADE,
  space_id UUID NOT NULL REFERENCES spaces ON DELETE CASCADE,
  parent_id UUID,
  name TEXT NOT NULL,
  size BIGINT NOT NULL,
  modified_at TIMESTAMPTZ,
  replaces UUID,
  expires_at TIMESTAMPTZ NOT NULL,
  -- The whole size is reserved while bytes arrive, later only what is there
  received BIGINT NOT NULL DEFAULT 0,
  touched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Where the bytes went, noted before they are moved. Needed after a crash in between.
  sealed_hash TEXT,
  -- The answer of a finished upload, for clients that did not receive it.
  result JSONB
);
CREATE INDEX uploads_user ON uploads (user_id);
`,
    down: `
ALTER TABLE nodes DROP CONSTRAINT nodes_version;
DROP TABLE uploads, versions, nodes, blobs, memberships, spaces, audit_events, preferences, device_logins, sessions, users, settings;
`
  }
];
