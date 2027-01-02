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
  -- Set by somebody else: has to be replaced at the next sign-in
  password_given BOOLEAN NOT NULL DEFAULT FALSE,
  -- Only after it was confirmed with a code
  email TEXT,
  disabled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX users_username ON users (LOWER(username));
CREATE UNIQUE INDEX users_email ON users (LOWER(email));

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
  -- The same for all accounts of one browser
  browser_id UUID,
  -- Another account of this browser is in front. Its token opens nothing until the person switches back.
  parked BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- When the person last proved who they are. Risky actions need this to be recent.
  confirmed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);
CREATE INDEX sessions_browser ON sessions (browser_id);
CREATE INDEX sessions_expiry ON sessions (expires_at);

-- One row while the second factor is on. The secret is encrypted with the server key.
CREATE TABLE second_factors (
  user_id UUID PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  secret TEXT NOT NULL,
  -- Time step of the last accepted code. No code works twice.
  last_step BIGINT NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0,
  failing_since TIMESTAMPTZ,
  -- Each lock without a right code in between lasts longer
  locks INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ
);
CREATE TABLE recovery_codes (
  user_id UUID NOT NULL REFERENCES second_factors ON DELETE CASCADE,
  code_mac TEXT NOT NULL,
  PRIMARY KEY (user_id, code_mac)
);

CREATE TABLE passkeys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users ON DELETE CASCADE,
  credential_id TEXT NOT NULL UNIQUE,
  public_key TEXT NOT NULL,
  counter BIGINT NOT NULL,
  transports TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ
);
CREATE INDEX passkeys_user ON passkeys (user_id);

-- Something begun that is finished once, within minutes: second step of a sign-in, passkey, mailed link or code.
CREATE TABLE tickets (
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN
    ('second_factor', 'first_password', 'second_factor_setup', 'recovery_codes', 'passkey', 'passkey_setup', 'password_reset', 'email', 'mail_test')),
  user_id UUID REFERENCES users ON DELETE CASCADE,
  data TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX tickets_user ON tickets (user_id);
CREATE INDEX tickets_expiry ON tickets (expires_at);

CREATE TABLE device_logins (
  poll_hash TEXT PRIMARY KEY,
  user_code TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('windows', 'linux', 'macos', 'android', 'ios')),
  name TEXT NOT NULL,
  approved_by UUID REFERENCES users ON DELETE CASCADE,
  -- Told to the app once, then the row goes
  refused BOOLEAN NOT NULL DEFAULT FALSE,
  -- Ends together with the browser that approved it
  approved_in UUID REFERENCES sessions ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX device_logins_person ON device_logins (approved_by);
CREATE INDEX device_logins_session ON device_logins (approved_in);

CREATE TABLE preferences (
  user_id UUID PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  theme TEXT NOT NULL CHECK (theme IN ('light', 'dark', 'system')),
  density TEXT NOT NULL CHECK (density IN ('comfortable', 'compact')),
  region TEXT NOT NULL CHECK (region IN ('system', 'en-GB', 'en-IN', 'en-US'))
);

CREATE TABLE audit_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  user_id UUID REFERENCES users ON DELETE SET NULL,
  -- Stays when the person is removed
  username TEXT,
  action TEXT NOT NULL,
  target TEXT,
  -- Where the request came from
  address TEXT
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
-- Without this, deleting many versions reads the whole table once for each
CREATE INDEX nodes_version_id ON nodes (version_id);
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
CREATE INDEX versions_author ON versions (created_by);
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
CREATE INDEX uploads_space ON uploads (space_id);
CREATE INDEX audit_events_user ON audit_events (user_id);
CREATE INDEX spaces_creator ON spaces (created_by);
`,
    down: `
ALTER TABLE nodes DROP CONSTRAINT nodes_version;
DROP TABLE uploads, versions, nodes, blobs, memberships, spaces, audit_events, preferences, device_logins, tickets,
  passkeys, recovery_codes, second_factors, sessions, users, settings;
`
  },
  {
    id: 2,
    name: 'worker_and_backups',
    up: `
-- Work for the worker, one after the other. The pages read the progress here.
CREATE TABLE jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind TEXT NOT NULL CHECK (kind IN ('use_disk', 'list', 'create', 'check', 'restore', 'copy', 'test_copy', 'delete_copy', 'replace')),
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'done', 'failed')),
  -- Secrets in here are encrypted with the server key
  input JSONB NOT NULL DEFAULT '{}',
  progress TEXT,
  result JSONB,
  error TEXT,
  -- Empty for work that the schedule asked for
  created_by UUID REFERENCES users ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ
);
CREATE INDEX jobs_state ON jobs (state, created_at);
CREATE INDEX jobs_person ON jobs (created_by);

-- What lies on the backup disk, so that the pages can show it without the disk.
CREATE TABLE backups (
  name TEXT PRIMARY KEY,
  key_number INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  -- Empty where the key of this backup is not known here
  files BIGINT,
  bytes BIGINT,
  copied BIGINT,
  seconds INTEGER,
  unreadable INTEGER,
  checked_at TIMESTAMPTZ,
  damaged INTEGER
);

-- Who owned a workspace when it was deleted. Going back to a backup gives it to them, not to earlier owners.
CREATE TABLE deleted_workspaces (
  space_id UUID PRIMARY KEY,
  owners UUID[] NOT NULL,
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Bytes of all versions in the space, trash included. Kept with every change, because adding them up for
-- each upload takes too long with many files.
ALTER TABLE spaces ADD COLUMN used_bytes BIGINT NOT NULL DEFAULT 0;
UPDATE spaces s SET used_bytes = (SELECT COALESCE(SUM(v.size), 0) FROM versions v JOIN nodes n ON n.id = v.node_id WHERE n.space_id = s.id);
CREATE INDEX uploads_open ON uploads (space_id) WHERE result IS NULL;
`,
    down: `
DROP INDEX uploads_open;
ALTER TABLE spaces DROP COLUMN used_bytes;
DROP TABLE deleted_workspaces, backups, jobs;
`
  },
  {
    id: 3,
    name: 'version_history',
    up: `
-- When newer content took its place. Empty for the current version. Older ones are kept for a time from then on.
ALTER TABLE versions ADD COLUMN replaced_at TIMESTAMPTZ;
-- Their time begins now: until now nobody could see them, so nobody could miss them. Also after restoring an old backup.
UPDATE versions v SET replaced_at = NOW()
  WHERE NOT EXISTS (SELECT 1 FROM nodes n WHERE n.version_id = v.id);
CREATE INDEX versions_replaced ON versions (replaced_at) WHERE replaced_at IS NOT NULL;
`,
    down: `
DROP INDEX versions_replaced;
ALTER TABLE versions DROP COLUMN replaced_at;
`
  },
  {
    id: 4,
    name: 'sharing',
    up: `
-- A file or folder for one person, one workspace, or everybody with a link. Besides memberships, the only way to files.
CREATE TABLE shares (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id UUID NOT NULL REFERENCES nodes ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('person', 'space', 'link')),
  user_id UUID REFERENCES users ON DELETE CASCADE,
  space_id UUID REFERENCES spaces ON DELETE CASCADE,
  rights TEXT NOT NULL CHECK (rights IN ('view', 'edit')),
  -- The link itself is shown once and never stored
  token_hash TEXT UNIQUE,
  password_hash TEXT,
  expires_at TIMESTAMPTZ,
  created_by UUID NOT NULL REFERENCES users ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((kind = 'person') = (user_id IS NOT NULL)),
  CHECK ((kind = 'space') = (space_id IS NOT NULL)),
  CHECK ((kind = 'link') = (token_hash IS NOT NULL)),
  CHECK (kind = 'link' OR password_hash IS NULL),
  CHECK (kind <> 'link' OR rights = 'view')
);
CREATE UNIQUE INDEX shares_person ON shares (node_id, user_id) WHERE kind = 'person';
CREATE UNIQUE INDEX shares_space ON shares (node_id, space_id) WHERE kind = 'space';
CREATE UNIQUE INDEX shares_link ON shares (node_id) WHERE kind = 'link';
CREATE INDEX shares_node ON shares (node_id);
CREATE INDEX shares_user ON shares (user_id);
CREATE INDEX shares_to_space ON shares (space_id);
CREATE INDEX shares_author ON shares (created_by);
-- New content for exactly this file, whatever its name is meanwhile
ALTER TABLE uploads ADD COLUMN node_id UUID;
`,
    down: `
ALTER TABLE uploads DROP COLUMN node_id;
DROP TABLE shares;
`
  },
  {
    id: 5,
    name: 'change_feed',
    up: `
-- What was moved out of which folder, and when last. Whoever sees only a shared folder cannot be told where an
-- item went, but has to hear that it is gone. One line for each pair, so this does not grow with every move.
CREATE TABLE departures (
  node_id UUID NOT NULL REFERENCES nodes ON DELETE CASCADE,
  from_parent UUID NOT NULL,
  revision BIGINT NOT NULL,
  PRIMARY KEY (node_id, from_parent)
);
-- One change can touch very many items, so the ID belongs to the place in the list
DROP INDEX nodes_revision;
CREATE INDEX nodes_revision ON nodes (space_id, revision, id);
`,
    down: `
DROP TABLE departures;
DROP INDEX nodes_revision;
CREATE INDEX nodes_revision ON nodes (space_id, revision);
`
  },
  {
    id: 6,
    name: 'favourites_and_grid',
    up: `
-- What somebody wants to find quickly. It gives no access: whoever loses that does not see it here either.
CREATE TABLE favourites (
  user_id UUID NOT NULL REFERENCES users ON DELETE CASCADE,
  node_id UUID NOT NULL REFERENCES nodes ON DELETE CASCADE,
  PRIMARY KEY (user_id, node_id)
);
CREATE INDEX favourites_node ON favourites (node_id);
ALTER TABLE preferences ADD COLUMN files_view TEXT NOT NULL DEFAULT 'list' CHECK (files_view IN ('list', 'grid'));
`,
    down: `
ALTER TABLE preferences DROP COLUMN files_view;
DROP TABLE favourites;
`
  },
  {
    id: 7,
    name: 'words_in_files',
    up: `
-- The words in each content, once and without order, for the search. Not in a backup: they can be found again.
CREATE TABLE texts (
  hash TEXT PRIMARY KEY REFERENCES blobs ON DELETE CASCADE,
  -- Empty: not read yet, or there are none
  words TSVECTOR,
  queued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  tries INTEGER NOT NULL DEFAULT 0,
  -- Somebody is reading it, or it went wrong. Not before this time again.
  retry_at TIMESTAMPTZ NOT NULL DEFAULT '-infinity',
  read_at TIMESTAMPTZ,
  -- Which reader it was. A better one reads everything again.
  reader INTEGER
);
CREATE INDEX texts_waiting ON texts (queued_at) WHERE read_at IS NULL;
CREATE INDEX texts_words ON texts USING gin (words);
-- These endings were not known as text before
UPDATE versions v SET mime_type = 'text/plain' FROM nodes n
  WHERE n.version_id = v.id AND v.mime_type = 'application/octet-stream' AND n.name_key ~ '\\.(log|ini|conf|cfg|toml|yml|yaml|sh|py|sql|srt)$';
UPDATE versions v SET mime_type = CASE WHEN n.name_key LIKE '%.htm' THEN 'text/html' WHEN n.name_key LIKE '%.tsv' THEN 'text/tab-separated-values' ELSE 'application/vnd.oasis.opendocument.presentation' END
  FROM nodes n WHERE n.version_id = v.id AND v.mime_type = 'application/octet-stream' AND n.name_key ~ '\\.(htm|tsv|odp)$';
`,
    down: `
DROP TABLE texts;
`
  },
  {
    id: 8,
    name: 'tags',
    up: `
-- Each space has its own. They go back to a backup together with the files.
CREATE TABLE tags (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id UUID NOT NULL REFERENCES spaces ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  UNIQUE (space_id, name_key)
);
CREATE TABLE node_tags (
  node_id UUID NOT NULL REFERENCES nodes ON DELETE CASCADE,
  tag_id UUID NOT NULL REFERENCES tags ON DELETE CASCADE,
  PRIMARY KEY (node_id, tag_id)
);
CREATE INDEX node_tags_tag ON node_tags (tag_id);
`,
    down: `
DROP TABLE node_tags, tags;
`
  },
  {
    id: 9,
    name: 'leftovers',
    up: `
-- Content on the disk that the database does not know, and since when. Deleted after a week.
CREATE TABLE leftovers (
  hash TEXT PRIMARY KEY,
  -- Of the file. Another one: it was put there again.
  stamp TEXT NOT NULL,
  seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- On how many days the running server has found it. The time while it is off does not count.
  looks INTEGER NOT NULL DEFAULT 1,
  counted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  looked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`,
    down: `
DROP TABLE leftovers;
`
  },
  {
    id: 10,
    name: 'notifications',
    up: `
-- What it is about is named, not copied: it goes together with the share or the workspace.
CREATE TABLE notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('share', 'workspace', 'backup')),
  share_id UUID REFERENCES shares ON DELETE CASCADE,
  space_id UUID REFERENCES spaces ON DELETE CASCADE,
  by_user UUID REFERENCES users ON DELETE SET NULL,
  -- For administrators, in words
  topic TEXT,
  title TEXT,
  text TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  read_at TIMESTAMPTZ,
  UNIQUE (user_id, share_id),
  UNIQUE (user_id, space_id),
  UNIQUE (user_id, topic),
  CHECK ((kind = 'share') = (share_id IS NOT NULL)),
  CHECK ((kind = 'workspace') = (space_id IS NOT NULL)),
  CHECK ((kind = 'backup') = (topic IS NOT NULL AND title IS NOT NULL AND text IS NOT NULL))
);
CREATE INDEX notifications_newest ON notifications (user_id, kind, created_at DESC);
CREATE INDEX notifications_share ON notifications (share_id);
CREATE INDEX notifications_space ON notifications (space_id);
CREATE INDEX notifications_by ON notifications (by_user);
-- Only of those who have chosen something else than usual
CREATE TABLE notification_settings (
  user_id UUID NOT NULL REFERENCES users ON DELETE CASCADE,
  kind TEXT NOT NULL,
  in_app BOOLEAN NOT NULL,
  mail BOOLEAN NOT NULL,
  mailed_at TIMESTAMPTZ,
  PRIMARY KEY (user_id, kind)
);
`,
    down: `
DROP TABLE notifications, notification_settings;
`
  },
  {
    id: 11,
    name: 'unfinished_uploads',
    up: `
-- Apps go on with their own uploads by themselves. Only those of a browser are offered to the person.
ALTER TABLE uploads ADD COLUMN by_browser BOOLEAN NOT NULL DEFAULT FALSE;
`,
    down: `
ALTER TABLE uploads DROP COLUMN by_browser;
`
  },
  {
    id: 12,
    name: 'who_deleted',
    up: `
ALTER TABLE nodes ADD COLUMN trashed_by UUID REFERENCES users ON DELETE SET NULL;
CREATE INDEX nodes_trashed_by ON nodes (trashed_by);
`,
    down: `
ALTER TABLE nodes DROP COLUMN trashed_by;
`
  },
  {
    id: 13,
    name: 'names_for_every_system',
    up: `
-- Dots and spaces at the end make no difference on Windows. Where two names become one, the younger gets a number.
UPDATE nodes SET name_key = rtrim(name_key, '. ')
  WHERE name_key ~ '[. ]$' AND rtrim(name_key, '. ') <> '' AND (trashed_at IS NOT NULL OR purged_at IS NOT NULL);
DO $$
DECLARE
  item RECORD;
  free_name TEXT;
  free_key TEXT;
  parts TEXT[];
  n INTEGER;
BEGIN
  FOR item IN SELECT id, space_id, parent_id, kind, rtrim(name, '. ') AS name, rtrim(name_key, '. ') AS key FROM nodes
    WHERE name_key ~ '[. ]$' AND rtrim(name_key, '. ') <> '' AND trashed_at IS NULL AND purged_at IS NULL ORDER BY created_at, id
  LOOP
    free_name := NULL;
    free_key := item.key;
    n := 1;
    WHILE EXISTS (SELECT 1 FROM nodes o WHERE o.space_id = item.space_id AND o.id <> item.id AND o.name_key = free_key
      AND COALESCE(o.parent_id, '00000000-0000-0000-0000-000000000000') = COALESCE(item.parent_id, '00000000-0000-0000-0000-000000000000')
      AND o.trashed_at IS NULL AND o.purged_at IS NULL)
    LOOP
      n := n + 1;
      parts := CASE WHEN item.kind = 'file' THEN regexp_match(item.name, '^(.+)([.][^.]{1,20})$') END;
      IF parts IS NULL THEN parts := ARRAY[item.name, '']; END IF;
      WHILE octet_length(parts[1] || ' (' || n || ')' || parts[2]) > 255 LOOP parts[1] := left(parts[1], -1); END LOOP;
      free_name := parts[1] || ' (' || n || ')' || parts[2];
      free_key := lower(free_name);
    END LOOP;
    IF free_name IS NULL THEN
      UPDATE nodes SET name_key = free_key WHERE id = item.id;
    ELSE
      UPDATE spaces SET revision = revision + 1 WHERE id = item.space_id;
      UPDATE nodes SET name = free_name, name_key = free_key, revision = (SELECT revision FROM spaces WHERE id = item.space_id) WHERE id = item.id;
    END IF;
  END LOOP;
END $$;
`,
    down: `
UPDATE nodes SET name_key = name_key || right(name, length(name) - length(rtrim(name, '. ')))
  WHERE name ~ '[. ]$' AND rtrim(name, '. ') <> '';
`
  },
  {
    id: 14,
    name: 'other_apps_and_locks',
    up: `
-- One for each program that uses WebDAV. As with sessions, only the hash is kept: they are long and random.
CREATE TABLE app_passwords (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users ON DELETE CASCADE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ
);
CREATE INDEX app_passwords_user ON app_passwords (user_id);
-- Who is changing a file. One for each file, and gone with the session or app password that holds it.
CREATE TABLE locks (
  node_id UUID PRIMARY KEY REFERENCES nodes ON DELETE CASCADE,
  token UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users ON DELETE CASCADE,
  session_id UUID REFERENCES sessions ON DELETE CASCADE,
  app_password_id UUID REFERENCES app_passwords ON DELETE CASCADE,
  -- What a program wrote about itself. Given back to programs only.
  owner TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  CHECK ((session_id IS NULL) <> (app_password_id IS NULL))
);
CREATE INDEX locks_user ON locks (user_id);
CREATE INDEX locks_session ON locks (session_id);
CREATE INDEX locks_app_password ON locks (app_password_id);
-- "Somebody ended your lock", with the reason
ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD COLUMN node_id UUID REFERENCES nodes ON DELETE CASCADE,
  ADD CONSTRAINT notifications_kind_check CHECK (kind IN ('share', 'workspace', 'backup', 'lock')),
  ADD CONSTRAINT notifications_lock_check CHECK ((kind = 'lock') = (node_id IS NOT NULL));
CREATE INDEX notifications_node ON notifications (node_id);
`,
    down: `
DELETE FROM notifications WHERE kind = 'lock';
DELETE FROM notification_settings WHERE kind = 'lock';
ALTER TABLE notifications DROP CONSTRAINT notifications_lock_check, DROP CONSTRAINT notifications_kind_check, DROP COLUMN node_id;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN ('share', 'workspace', 'backup'));
DROP TABLE locks, app_passwords;
`
  },
  {
    id: 15,
    name: 'both_versions_stay',
    up: `
-- Of the second version of a file: somebody has decided that both stay
ALTER TABLE nodes ADD COLUMN both_stay BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX nodes_second_versions ON nodes (space_id) WHERE name LIKE '% (conflicted copy %' AND NOT both_stay AND trashed_at IS NULL AND purged_at IS NULL;
`,
    down: `
DROP INDEX nodes_second_versions;
ALTER TABLE nodes DROP COLUMN both_stay;
`
  },
  {
    id: 16,
    name: 'calendars_and_contacts',
    up: `
-- What an app password opens. Those from before were given for files, so they open nothing more.
ALTER TABLE app_passwords ADD COLUMN opens TEXT NOT NULL DEFAULT 'files' CHECK (opens IN ('files', 'work'));
-- A calendar or an address book. Whoever is a member of its space sees it.
CREATE TABLE collections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id UUID NOT NULL REFERENCES spaces ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('calendar', 'contacts')),
  name TEXT NOT NULL,
  colour TEXT NOT NULL DEFAULT 'blue',
  -- Counts every change, so that programs can ask for what is new
  revision BIGINT NOT NULL DEFAULT 1,
  -- Traces of deleted entries are complete from here on
  traces_from BIGINT NOT NULL DEFAULT 0,
  bytes BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX collections_space ON collections (space_id);
-- One event, task or contact, as the text that programs exchange. The other columns are read from it, to find it.
CREATE TABLE entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  collection_id UUID NOT NULL REFERENCES collections ON DELETE CASCADE,
  -- The last part of its address for programs
  name TEXT NOT NULL,
  uid TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('event', 'task', 'contact')),
  data TEXT NOT NULL,
  version TEXT NOT NULL,
  revision BIGINT NOT NULL,
  -- From the first date to the last, a little too wide. No end: it goes on for ever.
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  done_at TIMESTAMPTZ,
  brief JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (collection_id, name)
);
CREATE UNIQUE INDEX entries_uid ON entries (collection_id, md5(uid));
CREATE INDEX entries_revision ON entries (collection_id, revision);
CREATE INDEX entries_time ON entries (collection_id, kind, starts_at);
CREATE TABLE gone_entries (
  collection_id UUID NOT NULL REFERENCES collections ON DELETE CASCADE,
  name TEXT NOT NULL,
  revision BIGINT NOT NULL,
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (collection_id, name)
);
-- Everybody begins with one of each
INSERT INTO collections (space_id, kind, name) SELECT s.id, k.kind, k.name FROM spaces s, (VALUES ('calendar', 'Personal'), ('contacts', 'Contacts')) AS k(kind, name) WHERE s.kind = 'personal';
`,
    down: `
DROP TABLE gone_entries, entries, collections;
DELETE FROM app_passwords WHERE opens <> 'files';
ALTER TABLE app_passwords DROP COLUMN opens;
`
  },
  {
    id: 17,
    name: 'pictures',
    up: `
-- When a picture was taken, as the camera wrote it: a time on the clock without a zone. Read from the content, for the timeline.
CREATE TABLE pictures (
  hash TEXT PRIMARY KEY REFERENCES blobs ON DELETE CASCADE,
  taken_at TIMESTAMP,
  read_at TIMESTAMPTZ,
  -- Another worker has it, or it went wrong. Not before this time again.
  retry_at TIMESTAMPTZ NOT NULL DEFAULT '-infinity'
);
CREATE INDEX pictures_waiting ON pictures (retry_at) WHERE read_at IS NULL;
CREATE INDEX versions_time ON versions (created_at);
`,
    down: `
DROP INDEX versions_time;
DROP TABLE pictures;
`
  },
  {
    id: 18,
    name: 'mailboxes',
    up: `
-- A mailbox at another server that somebody has connected. Its mails are never stored here. Read and written by crates/server.
CREATE TABLE mailboxes (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users ON DELETE CASCADE,
  address TEXT NOT NULL,
  name TEXT NOT NULL,
  imap_host TEXT NOT NULL,
  imap_port INT NOT NULL,
  imap_security TEXT NOT NULL CHECK (imap_security IN ('tls', 'starttls')),
  smtp_host TEXT NOT NULL,
  smtp_port INT NOT NULL,
  smtp_security TEXT NOT NULL CHECK (smtp_security IN ('tls', 'starttls')),
  username TEXT NOT NULL,
  -- Encrypted with the key of the server. Empty when that key was lost: then it has to be entered again.
  password TEXT,
  -- Another one after every change, so that no open connection of before is used again
  version UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX mailboxes_address ON mailboxes (user_id, LOWER(address));
`,
    down: `
DROP TABLE mailboxes;
`
  },
  {
    id: 19,
    name: 'office',
    up: `
-- The lock of a document that is open in the office server. Everybody who edits it there shares it, so it belongs to no session.
ALTER TABLE locks ADD COLUMN office TEXT;
ALTER TABLE locks DROP CONSTRAINT locks_check;
ALTER TABLE locks ADD CONSTRAINT locks_check CHECK (num_nonnulls(session_id, app_password_id, office) = 1);
`,
    down: `
DELETE FROM locks WHERE office IS NOT NULL;
ALTER TABLE locks DROP CONSTRAINT locks_check;
ALTER TABLE locks ADD CONSTRAINT locks_check CHECK ((session_id IS NULL) <> (app_password_id IS NULL));
ALTER TABLE locks DROP COLUMN office;
`
  },
  {
    id: 20,
    name: 'boards',
    up: `
-- Lists with cards. Like a calendar, a board belongs to a space, and its members see it. Read and written by crates/server.
CREATE TABLE boards (
  id UUID PRIMARY KEY,
  space_id UUID NOT NULL REFERENCES spaces ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX boards_space ON boards (space_id);
CREATE TABLE board_lists (
  id UUID PRIMARY KEY,
  board_id UUID NOT NULL REFERENCES boards ON DELETE CASCADE,
  name TEXT NOT NULL,
  position INT NOT NULL,
  -- Whatever lies here is finished, so nothing in it is late
  done BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX board_lists_board ON board_lists (board_id);
CREATE TABLE cards (
  id UUID PRIMARY KEY,
  list_id UUID NOT NULL REFERENCES board_lists ON DELETE CASCADE,
  position INT NOT NULL,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  due DATE,
  -- Another one after every change of what stands on it. Moving it is none.
  version UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX cards_list ON cards (list_id);
CREATE TABLE card_people (
  card_id UUID NOT NULL REFERENCES cards ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users ON DELETE CASCADE,
  PRIMARY KEY (card_id, user_id)
);
CREATE INDEX card_people_user ON card_people (user_id);
`,
    down: `
DROP TABLE card_people;
DROP TABLE cards;
DROP TABLE board_lists;
DROP TABLE boards;
`
  },
  {
    id: 21,
    name: 'talk',
    up: `
-- Conversations. They belong to the people in them, and to no space. Read and written by crates/server.
CREATE TABLE talk_rooms (
  id UUID PRIMARY KEY,
  -- Of a group. Two people need none.
  name TEXT,
  -- Two people have one conversation: both ids, the smaller first. Text, because it stays when one of them is removed.
  pair TEXT UNIQUE,
  -- Counts every change of a message, so that whoever was away asks only for what is new
  clock BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (num_nonnulls(name, pair) = 1)
);
CREATE TABLE talk_members (
  room_id UUID NOT NULL REFERENCES talk_rooms ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users ON DELETE CASCADE,
  manages BOOLEAN NOT NULL DEFAULT FALSE,
  -- Whoever is added later does not read what was written before
  since BIGINT NOT NULL DEFAULT 1,
  seen BIGINT NOT NULL DEFAULT 0,
  -- In the list of this person. A conversation of two is not, before the first message and after it was put away.
  shown BOOLEAN NOT NULL DEFAULT TRUE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (room_id, user_id)
);
CREATE INDEX talk_members_user ON talk_members (user_id);
CREATE TABLE talk_messages (
  room_id UUID NOT NULL REFERENCES talk_rooms ON DELETE CASCADE,
  -- The clock when it was written, and when it was changed last
  number BIGINT NOT NULL,
  mark BIGINT NOT NULL,
  -- Chosen by the page, so that one that is sent again is not there twice
  id UUID NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  user_id UUID REFERENCES users ON DELETE SET NULL,
  -- Whom it is about, such as somebody who was added
  about UUID REFERENCES users ON DELETE SET NULL,
  text TEXT NOT NULL DEFAULT '',
  -- Without a reference: the file can be gone, and the message says what it was
  file_id UUID,
  file_name TEXT,
  -- Of a planned meeting. Its title is the text.
  meets_at TIMESTAMPTZ,
  meets_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ,
  PRIMARY KEY (room_id, number)
);
CREATE INDEX talk_messages_meets ON talk_messages (room_id, meets_until) WHERE meets_until IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX talk_messages_mark ON talk_messages (room_id, mark);
CREATE INDEX talk_messages_user ON talk_messages (user_id);
CREATE INDEX talk_messages_about ON talk_messages (about);
`,
    down: `
DROP TABLE talk_messages;
DROP TABLE talk_members;
DROP TABLE talk_rooms;
`
  }
];
