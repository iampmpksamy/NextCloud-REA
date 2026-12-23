"""Planning facts that are not in registry.py: task-to-feature map, endpoint contracts, milestone detail."""
TASK_F = {k: v.split() for k, v in (l.split("=") for l in """M01.06=F-SET-01
M01.07=F-SET-01
M01.08=F-CONN-01
M01.09=F-CONN-03
M01.10=F-AUTH-01 F-AUTH-02
M01.11=F-DRV-01
M02.01=F-AUTH-01 F-AUTH-02
M02.02=F-CONN-01
M02.03=F-CONN-04
M02.04=F-AUTH-04
M02.05=F-AUTH-04
M02.06=F-AUTH-05
M02.07=F-AUTH-07
M02.08=F-AUTH-08
M02.09=F-AUTH-03
M02.10=F-SET-01 F-ADM-06
M03.01=F-DRV-01 F-DRV-05
M03.02=F-DRV-02
M03.03=F-DRV-03
M03.04=F-DRV-03
M03.05=F-DRV-04
M03.06=F-DRV-05
M03.07=F-DRV-06 F-DRV-07
M03.08=F-SHR-02 F-SHR-03
M03.09=F-SHR-01
M03.10=F-DRV-08
M03.11=F-DRV-09
M03.12=F-DRV-10 F-DRV-11
M04.01=F-SYN-05
M04.02=F-SYN-01
M04.03=F-SYN-01
M04.04=F-SYN-01
M04.05=F-SYN-01
M04.06=F-SYN-01
M04.07=F-SYN-02
M04.08=F-SYN-04
M04.09=F-SYN-03
M04.10=F-SYN-05
M04.11=F-SYN-05
M04.12=F-SYN-06
M04.13=F-SYN-06
M04.14=F-SYN-07
M04.15=F-SYN-08
M05.01=F-MOB-01
M05.02=F-MOB-07
M05.03=F-MOB-01
M05.04=F-MOB-07
M05.05=F-DRV-03
M05.06=F-MOB-02
M05.07=F-MOB-01
M05.08=F-MOB-05
M05.09=F-MOB-03
M05.10=F-AUTH-09
M05.11=F-MOB-06
M05.12=F-MOB-04
M05.13=F-MOB-04
M06.01=F-OFC-01
M06.02=F-CAL-01
M06.03=F-CON-01
M06.04=F-MAIL-01
M06.05=F-NOTE-01
M06.06=F-TASK-01
M06.07=F-PHO-01
M06.08=F-MED-01
M06.09=F-BRD-01
M06.10=F-ACT-01
M07.01=F-TLK-01
M07.02=F-TLK-01
M07.03=F-TLK-01
M07.04=F-TLK-02
M07.05=F-TLK-02
M07.06=F-TLK-03
M07.07=F-TLK-02
M07.08=F-TLK-02
M07.09=F-TLK-02
M07.10=F-TLK-04
M07.11=F-NTF-01 F-MOB-06
M07.12=F-TLK-02
M08.01=F-AI-04
M08.02=F-AI-04
M08.03=F-AI-04
M08.04=F-AI-03
M08.05=F-AI-01
M08.06=F-AI-01 F-AI-03
M08.07=F-AI-01
M08.08=F-AI-09
M08.09=F-AI-01
M08.10=F-AI-06
M08.11=F-AI-02
M08.12=F-AI-07
M08.13=F-AI-02 F-AI-08
M08.14=F-AI-04
M08.15=F-AI-05
M08.16=F-AI-02
M09.01=F-APP-01
M09.02=F-APP-02
M09.03=F-APP-02
M09.04=F-APP-01
M09.05=F-APP-01
M09.07=F-FLW-01
M09.08=F-FLW-01 F-FLW-02
M09.09=F-FLW-01
M09.10=F-AI-08
M09.11=F-APP-02
M09.12=F-APP-02
M10.02=F-ADM-07
M10.03=F-ADM-07
M10.04=F-ADM-07
M10.05=F-ADM-07
M10.06=F-ADM-02
M10.07=F-ADM-02
M10.08=F-ADM-03
M10.09=F-ADM-01
M10.10=F-ADM-04
M10.11=F-ADM-05
M10.12=F-ADM-05
M10.13=F-ADM-01
M10.14=F-ADM-01
M11.03=F-DRV-03
M11.04=F-DRV-12
M11.05=F-SYN-09
M11.06=F-SHR-01
M11.07=F-SYN-01
M11.08=F-DRV-09
M11.09=F-ADM-08
M11.10=F-ADM-08""".splitlines())}

# path prefix -> (permission, request, response, where it is kept, state). State: prototype = exists and is tested on milestone/03-own-server
CONTRACT = [
 ("/server-info", "none", "none", "product, version, server generation, enabled modules", "settings", "design"),
 ("/setup/restore/open", "only the browser that last entered setup code and recovery key", "reviewed list, new password of one administrator", "server opens for everybody", "users, sessions", "design"), ("/setup/restore/access", "only the browser that last entered setup code and recovery key", "none", "administrators, members, workspaces, shares, disabled accounts", "users, memberships, shares", "design"), ("/setup/restore", "code from the server log, until the server is opened", "backup location, recovery key", "progress, check result", "worker", "design"), ("/setup/checks", "admin", "none", "address, certificate, storage, backup target", "live", "design"), ("/setup/steps", "admin", "step values", "check result", "settings", "design"),
 ("/setup", "code from the server log", "code, name, username, password", "whether setup is open; signed-in administrator", "users", "prototype"),
 ("/auth/login", "none, rate limited", "username, password", "session cookie, or second factor needed", "users, sessions", "prototype"), ("/auth/password-reset/complete", "one-time token from the mail", "token, new password", "none; all sessions end", "password_resets, users", "design"), ("/auth/password-reset", "none, rate limited", "username or mail address", "always the same answer", "password_resets", "design"), ("/auth/confirm", "session", "password and code, or a passkey", "session marked as recently confirmed for 10 minutes", "sessions", "design"), ("/auth/passkey", "none, rate limited", "nothing; then the signed answer", "one-time challenge; then a session cookie", "passkeys, sessions", "design"), ("/auth/second-factor", "first step done", "code or recovery code", "session cookie", "users", "design"),
 ("/auth/logout", "session", "none", "none", "sessions", "prototype"), ("/auth/session", "session", "none", "person, CSRF token, preferences", "sessions", "prototype"),
 ("/account/preferences", "session", "theme, density; language follows in M02", "saved preferences", "preferences", "prototype"), ("/account/second-factor", "session and password", "secret, code", "recovery codes, once", "users", "design"), ("/account/email/confirm", "one-time token from the mail", "token", "saved address; notice to the old one", "users", "design"), ("/account/email", "session and password", "new address", "a message to the new address", "users", "design"), ("/account/password", "session and password", "old and new password", "none; other sessions end. Removing passkeys and app passwords is designed", "users, sessions", "prototype"), ("/account/passkeys", "session and password", "passkey registration, name", "passkeys", "passkeys", "design"), ("/account/app-passwords", "session", "name, scope", "password, once; list without passwords", "app_passwords", "design"),
 ("/health", "none", "none", "state of database and storage", "live", "prototype"), ("/roadmap", "none", "none", "released and planned parts", "code", "prototype"), ("/modules", "session", "none", "modules this person can use", "settings", "design"),
 ("/accounts", "session", "account id", "accounts used in this browser; new session token", "sessions", "design"),
 ("/devices/login/{code}/approve", "session in a browser", "none", "none", "device_logins", "prototype"), ("/devices/login/{code}", "session", "none", "name and system of the device; or refused", "device_logins", "prototype"), ("/devices/login/poll", "poll token", "poll token", "state; device token, once", "sessions", "prototype"), ("/devices/login", "none, rate limited", "system, device name", "code, poll token, address to approve", "device_logins", "prototype"), ("/devices", "session", "device id", "browsers and devices of this person", "sessions", "prototype"),
 ("/files/{id}/lock", "file.write; breaking: holder, manager or owner", "minutes, or reason for breaking", "lock with holder and end; 423 if held by somebody else", "locks", "design"), ("/files/{id}/content", "file.read", "Range", "bytes, always as a download", "data folder", "prototype"), ("/files/{id}/preview", "file.read", "size", "image", "worker", "design"), ("/files/{id}/versions", "file.read or file.write", "version id", "versions; restored version", "versions", "design, versions are already kept"), ("/files/{id}/tags", "file.write", "tag ids", "tags", "tags (new table)", "design"),
 ("/files/batch", "file.write", "operation, ids, rule for taken names", "result per item", "nodes", "design; single items exist"), ("/files?filter", "file.read", "filter", "items", "nodes", "design"), ("/files/{id}", "file.read", "item id", "item with version and checksum", "nodes", "prototype"), ("/files", "file.read", "folder id; the space or share is designed", "path and items", "nodes", "prototype"),
 ("/uploads/{id}/complete", "file.write", "checksum (optional in the prototype, will be required), new name or replaced version", "item, or 409 with the existing one. A repeated call gets 404 in the prototype and will get the same item", "versions, data folder", "prototype"), ("/uploads", "file.write", "folder, name, size, and space (designed); then bytes from a position", "received bytes", "uploads, data folder", "prototype"),
 ("/search", "session", "words, type, owner, date, folder", "items the person can open", "search index (M03)", "design"), ("/sharees", "session", "words", "people and workspaces", "users, workspaces", "design"), ("/shares", "share.manage", "item, person or link, rights, end date, password", "share", "shares", "design"),
 ("/public/{token}/unlock", "link token", "password in the body", "short-lived cookie for this link", "shares", "design"), ("/public", "link token", "none", "item name, size, rights, whether a password is needed", "shares", "design"),
 ("/sync/scopes", "session", "none", "spaces and shares this person may see, each with its number", "spaces, shares", "design"),
 ("/sync/changes", "file.read", "last known number; the space or share is designed", "changes after it, with markers for deleted items", "nodes", "prototype"),
 ("/trash", "file.write", "item id", "items; restored item; number deleted", "nodes", "prototype"), ("/notifications", "session", "id", "notifications", "notifications (new table)", "design"), ("/activity", "session", "cursor", "events of items the person can open", "audit_events, nodes", "design"),
 ("/conflicts", "file.write", "decision", "both versions with device name; result", "conflicts", "design"), ("/office", "file.write", "file id", "editor address, short-lived token", "office service by WOPI", "design"),
 ("/calendars", "session", "none", "calendars", "calendar store, also served by CalDAV", "design"), ("/events", "calendar.write", "range or event", "events", "calendar store", "design"), ("/contacts", "session", "contact", "contacts", "contact store, also served by CardDAV", "design"), ("/tasks", "session", "task", "tasks", "calendar store", "design"),
 ("/mail/accounts", "session", "IMAP and SMTP server, name, password", "test result, mailbox without the password", "stored_secrets", "design"), ("/mail/drafts", "session", "draft", "saved draft", "drafts folder of the mailbox", "design"), ("/mail", "session", "folder, message", "messages; send receipt", "the person's mailbox by IMAP and SMTP", "design"), ("/notes", "session", "note", "notes", "Markdown files in the drive", "design"), ("/boards", "session", "board id", "lists and cards", "boards (new tables)", "design"), ("/cards", "board.write", "list, position, fields", "card", "boards (new tables)", "design"),
 ("/photos", "file.read", "cursor", "photos by day", "nodes, worker", "design"), ("/talk", "room member", "room, message, call action", "messages, call tickets, signals", "talk tables, TURN", "design"),
 ("/workspaces", "member; owner for changes", "name, kind, rules, members and roles", "workspace", "workspaces, memberships", "design"),
 ("/ai/chat", "ai.use", "question, workspace or own, source ids", "streamed answer with citation ids", "assistant", "design"), ("/ai/sources", "ai.use; owner for a workspace", "folders, consent", "sources and their state", "ai_sources", "design"), ("/ai/providers", "admin", "kind, model, limits, secret", "provider without the secret", "settings", "design"), ("/ai/usage", "admin", "range", "tokens and cost", "assistant", "design"),
 ("/ai/conversations", "ai.use", "conversation id", "own conversations, kept 90 days", "assistant", "design"), ("/ai/memories", "ai.use", "item id", "own remembered items", "assistant", "design"), ("/ai", "ai.use", "id, decision or document", "citation, proposal, report or fields", "assistant", "design"),
 ("/apps", "admin", "app id, accepted permissions", "apps, state, compatibility", "app registry", "design"), ("/automations", "automation.manage", "definition", "automation, test result", "automations", "design"),
 ("/admin/mail", "admin, recent sign-in", "server, sender, password; test address", "settings without the password; test result", "settings, stored_secrets", "design"), ("/admin/users/{id}/recover", "admin, recent sign-in", "new password, or second factor off", "none; sessions end, audit entry, notice to the person", "users, stored_secrets", "design"), ("/admin/users", "admin, recent sign-in for roles", "account, role, limit; a first password only when creating, to be changed at the first sign-in. The prototype also takes a password when editing; that part moves to /recover", "accounts", "users", "prototype"), ("/admin/status", "admin", "none", "version, people, stored and free bytes", "live", "prototype"), ("/admin/audit", "admin", "cursor", "time, person, action, target. Filters, address, result and export are designed", "audit_events", "prototype"),
 ("/admin/backups/settings", "admin, recent sign-in", "target, schedule", "settings without secrets", "settings", "design"), ("/admin/backups/recovery-key", "admin and password", "part of the saved key", "new key with its number, once; or confirmed", "server key", "design"), ("/admin/backups", "admin", "target, schedule", "backups with their check", "backups, worker", "design"), ("/admin/restores", "admin, recent sign-in", "backup id; server name to confirm", "copy, its check, result", "backups, worker", "design"), ("/admin/imports", "admin", "folder, person, trial or real", "counts, list of problems", "imports (new table)", "design"), ("/admin/updates", "admin, recent sign-in", "version", "state and job id", "host agent", "design"), ("/admin/rollback", "admin, recent sign-in", "version, server name to confirm", "changes that would be lost; state", "host agent", "design"), ("/admin", "admin", "action parameters", "state and job id", "api and worker", "design"),
 ("/account", "session", "name, picture", "saved account", "users", "design; reading exists as prototype")]
def contract(path): return next((c for c in CONTRACT if path.startswith(c[0])), None)

# milestone -> scope detail. "done" is the completion requirement stated in the approved brief ("" where the brief gives none).
M = {
 "M01": dict(weeks="W1 to W3", objective="Foundation, first web app and one approved design.", depends="None", done="Done in v0.1.0: a web app showed files of another server. Kept in the history.",
   security="Origin checks, encrypted secrets, log redaction", tests="Unit, security, integration, end to end on staging", risks="Design approved without checking real device limits", rollback="Design files only; revert the branch", deliverables="Web v0.1.0, design packages M01-R1 and M01-R2"),
 "M02": dict(weeks="W3 to W8, shared with M03", objective="A server that needs no other server: setup, people, roles, devices and security.", depends="M01-R2 approved", done="Two people use one server; neither can reach anything of the other on any route, and a revoked device is cut off at once.",
   security="Slow password hashes, second factor, CSRF token, headers, rate limits, audit log, setup code", tests="Cross-account access attempts on every route; revocation while in use", risks="Losing the only administrator: removal is blocked, and a reset command on the machine rescues a forgotten password or lost second factor", rollback="Migrations have a way back; the earlier version stays on its branch", deliverables="Server v0.2.0, accounts, devices, workspaces"),
 "M03": dict(weeks="W3 to W8, shared with M02", objective="Files that are safe on our own storage: upload, trash, versions, sharing, search, backup.", depends="M02", done="Every file comes back with the same checksum after broken uploads, a killed server, and a restore onto an empty machine that has only the backup and its recovery key.",
   security="Checksums on every write, no silent overwrite, downloads never run as pages, share rules", tests="Fault injection at every step of an upload; two writers; backup during heavy use; restore drill within the time target; a scripted sync client that is ahead of the backup; rights of others on every route", risks="Data loss through our own mistakes. No real files before the restore drill passed", rollback="Database and data folder are restored together from the last backup", deliverables="Drive v0.3.0 with backup"),
 "M04": dict(weeks="W8 to W14", objective="Windows and Linux apps that never lose an edit, and other apps through WebDAV.", depends="M03", done="Creating or modifying a file on Windows automatically synchronizes it to the server and Linux client, with verified conflict recovery.",
   security="Keystore only, signed updates, path normalisation, no elevated service", tests="Fault injection: kill, full disk, clock change, case and reserved names; two-client convergence", risks="Virtual files on Linux; code-signing cost", rollback="Installer keeps the previous version; journal is rebuilt from both sides", deliverables="MSI, Flatpak, deb, rpm, AppImage"),
 "M05": dict(weeks="W13 to W19", objective="Files, backup and sharing within mobile system limits.", depends="M03, M04", done="The brief sets no single test. Proposed: camera backup survives restart and system limits on one real device of each kind.",
   security="Biometric lock, no names in push payloads, encrypted cache", tests="Real devices: background limits, low storage, permission refusal", risks="macOS, Xcode and signing accounts are missing. iOS wakes the app between upload parts, so large videos may be slow: test on a device first. Push needs the owner's decision on ADR-023", rollback="Staged store rollout", deliverables="APK, AAB, iOS build"),
 "M06": dict(weeks="W18 to W25, shared with M07", objective="Work modules with their own storage and open standards.", depends="M03", done="Calendar, contacts and tasks survive a round trip with another app; documents and notes are files in the drive.",
   security="Mail HTML isolation, WOPI token scope", tests="Round trip with other CalDAV, CardDAV and IMAP software", risks="Office needs a separate service; mail depends on the person's mailbox", rollback="Each module has its own flag", deliverables="Ten modules"),
 "M07": dict(weeks="W18 to W25, shared with M06", objective="Messages and calls between accounts.", depends="M05 for phone apps, M06 for calendar", done="Two separate accounts must be able to exchange messages and establish audio/video calls over LAN and WAN connections.",
   security="Short-lived TURN credentials, room membership checks", tests="Calls across NAT, network switch during a call", risks="Calls across strict networks need a TURN server", rollback="Module flag", deliverables="Talk on every platform"),
 "M08": dict(weeks="W24 to W31, shared with M09", objective="A personal and a business assistant: answers with sources, actions only after approval.", depends="M03, M06, M07 for call transcripts", done="The brief sets no single test. Proposed: no answer cites a file the person cannot open, and no write happens without a stored approval.",
   security="Injection tests, consent per source, secret redaction, external models off by default", tests="Permission-change tests on the index; injection corpus; refusal without sources", risks="Prompt injection; weak local hardware", rollback="Turn the gateway off; delete the index", deliverables="Assistant, gateway, usage page"),
 "M09": dict(weeks="W24 to W31, shared with M08", objective="Extensions and automations with narrow permissions.", depends="M02, M08", done="The brief sets no single test. Proposed: an app can do nothing outside the permissions shown at installation.",
   security="Signed manifests, sandbox, scoped tokens", tests="Permission escape attempts; retry and duplicate delivery", risks="Third-party code quality", rollback="Disable one app without restarting", deliverables="Catalogue, SDK, automations"),
 "M10": dict(weeks="W30 to W34", objective="Keep a server healthy: updates, storage on a NAS, monitoring, many people.", depends="M02, M03", done="An update that fails its check returns to the previous version without losing data.",
   security="Recent sign-in for risky actions, least-privilege host agent, encrypted backups", tests="Failed update, manual rollback, storage that disappears", risks="A host agent needs strong rights", rollback="Automatic return to the last backup", deliverables="Compose bundle, administration"),
 "M11": dict(weeks="W33 to W39", objective="Bring files in from disks and exports, and grow beyond one machine.", depends="M03, M10", done="An import of 100,000 files matches its source by checksum, and the source is unchanged.",
   security="Import runs with read-only access to the source", tests="Import on a copy, repeated and interrupted", risks="Names that differ only in capitals", rollback="Imported items carry a mark and can be removed together", deliverables="Import, S3 storage"),
 "M12": dict(weeks="W37 to W44", objective="A signed, documented, accessible 1.0.", depends="M02 to M10", done="The brief sets no single test. Proposed: every item of the production checklist has evidence.",
   security="External audit, dependency and image scan", tests="Load, regression, assistive technology", risks="Store review, certificates", rollback="Previous signed release stays available", deliverables="v1.0.0")}

# endpoints whose module arrives later than the first screen that can show them
LATER = {"/activity": "M06", "/modules": "M06", "/devices/login": "M02", "/sync/": "M03", "/server-info": "M03"}

# Tasks of the approved brief that change with the own server. (new milestone, what happens)
TASK_CHANGES = {
 "M01.08": ("M04", "Kept for the apps; the web app needs no address"), "M01.09": ("done", "Done in v0.1.0 for another server; removed from the product, kept in the history"), "M01.10": ("done", "Done in v0.1.0; replaced by own accounts"), "M01.11": ("done", "Done in v0.1.0; replaced by own storage"),
 "M02.01": ("M02", "Replaced: own sign-in and approval of apps by code"), "M02.02": ("M04", "Replaced: apps ask for the server address"), "M02.06": ("M02", "Own second factor instead of the other server's"),
 "M10.01": ("M02", "Moved forward: the server is the product"), "M10.02": ("M02", "Moved forward"), "M10.06": ("M02", "Moved forward"), "M10.07": ("M02", "Moved forward"), "M10.10": ("M03", "Moved forward: no real files without backup"),
 "M11.01": ("M01", "Decided by ADR-017"), "M11.02": ("M02", "Moved forward"), "M11.03": ("M03", "Split: local storage in M03, S3 as main storage in M11"), "M11.04": ("M04", "Moved forward: needed by WebDAV and Office"), "M11.05": ("M04", "Moved forward for other apps"), "M11.06": ("M03", "Moved forward"), "M11.07": ("M03", "Moved forward: change feed"), "M11.08": ("M03", "Moved forward"),
 "M11.09": ("M11", "Replaced: import from any folder or export, no connection to another server"), "M11.10": ("M11", "Kept for the import"), "M11.11": ("M11", "Kept for the import")}
