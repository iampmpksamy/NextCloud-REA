"""Planning facts that are not in registry.py: task-to-feature map, endpoint contracts, milestone detail."""
TASK_F = {k: v.split() for k, v in (l.split("=") for l in """M01.06=F-SET-01
M01.07=F-SET-01
M01.08=F-CONN-01
M01.09=F-CONN-03
M01.10=F-AUTH-01 F-AUTH-02
M01.11=F-DRV-01
M02.01=F-AUTH-01
M02.02=F-CONN-04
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
M08.08=F-AI-01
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
M10.14=F-ADM-01""".splitlines())}

# path prefix -> (permission, request, response, upstream or store, evidence)
CONTRACT = [
 ("/servers/discover", "none", "url, allowPrivateLan", "origin, product, version, maintenance, modules, latency", "status.php, OCS capabilities", "implemented"),
 ("/auth/login-flow", "none", "server URL, or flow id", "login URL, then session cookie", "Login Flow v2", "implemented"),
 ("/auth/credentials", "none", "server URL, username, app password", "session cookie", "OCS user, WebDAV probe", "implemented"),
 ("/auth/logout", "session", "none", "whether the upstream password was revoked", "DELETE core/apppassword", "implemented"),
 ("/auth/session", "session", "none", "user, server, quota, expiry", "cloud_sessions", "implemented"),
 ("/health", "none", "none", "status of API and store", "local", "implemented"), ("/roadmap", "none", "none", "milestones", "local", "implemented"),
 ("/preferences", "session", "theme, density, later language", "saved preferences", "user_preferences", "implemented"),
 ("/diagnostics", "none; events need a session", "none", "security flags; this person's recent checks, secrets removed", "diagnostic_events", "implemented"),
 ("/ai/capabilities", "none", "none", "enabled: false until M08", "local", "implemented"),
 ("/accounts", "session", "account id", "accounts of this person; new session scope", "accounts (new table)", "own design"),
 ("/devices/login-flow", "none", "server URL and device name, or flow id", "login URL; then device token, and for desktop its own app password once", "Login Flow v2, devices (new table)", "OBSERVED"),
 ("/devices", "session", "device id", "devices; revoked or pending", "devices (new table); DELETE core/apppassword, signed in with that device's password", "OBSERVED"),
 ("/files/preview", "file.read", "path, size", "image", "core/preview", "OBSERVED"), ("/files/content", "file.read", "path, Range", "stream", "WebDAV GET", "OBSERVED"),
 ("/files/batch", "file.write", "operation, paths, conflict rule", "result per item", "WebDAV MOVE, COPY, DELETE, MKCOL", "OBSERVED"),
 ("/files/{id}/versions", "file.read or file.write", "version id", "versions; restored version", "versions DAV", "OBSERVED"), ("/files/{id}/tags", "file.write", "tag ids", "tags", "systemtags DAV", "OBSERVED"),
 ("/files", "file.read", "path, filter, cursor", "items with ETag and permissions", "WebDAV PROPFIND", "implemented for path"),
 ("/uploads", "file.write", "path, size, checksum, chunk", "upload id, received chunks, final ETag", "uploads DAV", "OBSERVED"),
 ("/search", "session", "query, type, owner, date, folder", "results the person can open", "unified search", "DOCUMENTED"),
 ("/sharees", "session", "query", "people and groups", "sharees API", "OBSERVED"), ("/shares", "share.manage", "path, target, rights, expiry, password; share id to change or stop", "share", "files_sharing OCS", "DOCUMENTED"),
 ("/public/{token}/unlock", "link token", "password in the body", "short-lived cookie for this link", "public share", "DOCUMENTED"),
 ("/public", "link token", "token", "item name, size, rights, whether a password is needed", "public share", "DOCUMENTED"), ("/trash", "file.write", "item id", "items; restored path", "trashbin DAV", "OBSERVED"),
 ("/notifications", "session", "id", "notifications", "notifications OCS", "OBSERVED"), ("/activity", "session", "cursor", "events", "activity API v2", "OBSERVED"),
 ("/conflicts", "file.write", "decision", "both versions with device name; result", "conflicts (new table), reported by the device", "own design"),
 ("/office", "file.write", "file id", "editor URL, short-lived token", "WOPI or ONLYOFFICE", "DOCUMENTED"),
 ("/calendars", "session", "none", "calendars", "CalDAV", "DOCUMENTED"), ("/events", "calendar.write", "range or event", "events with ETag", "CalDAV", "DOCUMENTED"),
 ("/contacts", "session", "contact", "contacts with ETag", "CardDAV", "DOCUMENTED"), ("/mail", "session", "folder, message", "messages; send receipt", "Mail app or IMAP and SMTP", "UNVERIFIED"),
 ("/notes", "session", "note", "notes with ETag", "Notes app API", "UNVERIFIED"), ("/tasks", "session", "task", "tasks", "CalDAV VTODO", "DOCUMENTED"),
 ("/boards", "session", "board id", "lists and cards", "Deck app API", "UNVERIFIED"), ("/cards", "board.write", "list, position, fields", "card", "Deck app API", "UNVERIFIED"),
 ("/photos", "file.read", "cursor", "photos by day", "WebDAV search, core/preview", "DOCUMENTED"),
 ("/talk", "room member", "room, message, call action", "messages, call tickets, signals", "Talk app API and signaling", "UNVERIFIED"),
 ("/ai/chat", "ai.use", "question, source ids", "streamed answer with citation ids", "AI gateway", "own design"), ("/ai/sources", "ai.use", "paths, consent", "sources and index state", "ai_sources (new table)", "own design"),
 ("/ai/providers", "admin", "kind, model, limits, secret", "provider without the secret", "AI gateway", "own design"), ("/ai/usage", "admin", "range", "tokens and cost", "AI gateway", "own design"),
 ("/ai/conversations", "ai.use", "conversation id", "own conversations; kept 90 days", "ai_conversations (new table)", "own design"), ("/ai/memories", "ai.use", "item id", "own remembered items", "ai_memories (new table)", "own design"),
 ("/ai", "ai.use", "id, decision or document", "citation, proposal or fields", "AI gateway", "own design"),
 ("/workspaces", "member; admin to change members", "workspace id, members and roles", "workspaces; new scope", "workspaces, memberships (new tables)", "own design"),
 ("/apps", "admin", "app id, accepted permissions", "apps, state, compatibility", "app registry", "own design"), ("/automations", "automation.manage", "definition", "automation, test result", "automations (new table)", "own design"),
 ("/admin/users", "admin", "account, groups, quota", "accounts", "provisioning_api", "OBSERVED"), ("/admin/metrics", "admin", "none", "CPU, memory, disk", "serverinfo", "OBSERVED"),
 ("/admin/audit", "admin", "filters, cursor", "audit events", "audit_events (new table)", "own design"), ("/admin", "admin", "action parameters", "state and job id", "host agent, worker", "own design"),
 ("/setup/code", "none, rate limited", "setup code", "one-time setup token", "host agent", "own design"),
 ("/setup", "one-time setup token", "step values", "check results", "host agent", "own design")]
def contract(path): return next((c for c in CONTRACT if path.startswith(c[0])), None)

# milestone -> scope detail. "done" is the completion requirement stated in the approved brief ("" where the brief gives none).
M = {
 "M01": dict(weeks="W1 to W3", objective="Prove the connection, sign-in and read-only files, and approve one design.", depends="None", done="A functional web application connects to a test Nextcloud server, authenticates a user and displays actual files.",
   security="Origin checks, encrypted secrets, log redaction", tests="Unit, security, integration, end to end on staging", risks="Design approved without checking real device limits", rollback="Design files only; revert the branch", deliverables="Web v0.1.0, design package"),
 "M02": dict(weeks="W3 to W8, shared with M03", objective="Several people and devices, each isolated and revocable.", depends="M01", done="Multiple users can authenticate independently, with proper isolation, logout and credential revocation.",
   security="CSRF token, CSP and security headers, rate limits, encrypted poll token, permission on every route, audit log", tests="Cross-account access attempts on every route; revocation while in use", risks="Role model disagrees with upstream groups", rollback="Down migration; sessions are re-created by signing in", deliverables="API v0.2.0, account and device screens"),
 "M03": dict(weeks="W3 to W8, shared with M02", objective="Safe write operations on real files.", depends="M02", done="Real file operations must work between 6DAiNAS Cloud and Nextcloud without corrupting existing files.",
   security="Path traversal tests, content type isolation for previews, share defaults from server policy", tests="Checksum after every transfer; interruption at every chunk; two writers on one file", risks="Data loss through overwrite", rollback="Writes behind a server flag; Trash and versions stay on", deliverables="Web drive v0.3.0"),
 "M04": dict(weeks="W8 to W14", objective="Two-way sync that never loses an edit.", depends="M03", done="Creating or modifying a file on Windows automatically synchronizes it to the server and Linux client, with verified conflict recovery.",
   security="Keystore only, signed updates, path normalisation, no elevated service", tests="Fault injection: kill, full disk, clock change, case and reserved names; two-client convergence", risks="Virtual files on Linux; code-signing cost", rollback="Installer keeps the previous version; journal is rebuilt from both sides", deliverables="MSI, Flatpak, deb, rpm, AppImage"),
 "M05": dict(weeks="W13 to W19", objective="Files, backup and sharing within mobile system limits.", depends="M03; sync rules of M04", done="The brief sets no single test. Proposed: camera backup survives restart and system limits on one real device of each kind.",
   security="Biometric lock, no names in push payloads, encrypted cache", tests="Real devices: background limits, low storage, permission refusal", risks="macOS, Xcode and signing accounts are missing", rollback="Staged store rollout", deliverables="APK, AAB, iOS build"),
 "M06": dict(weeks="W18 to W25, shared with M07", objective="Work modules that read and save real data.", depends="M03", done="Supported productivity applications must read and save real user data through their respective APIs.",
   security="Mail HTML isolation, WOPI token scope", tests="Round trip with a second client for each protocol", risks="Upstream apps not installed on the server", rollback="Each module has its own flag", deliverables="Ten modules"),
 "M07": dict(weeks="W18 to W25, shared with M06", objective="Messages and calls between accounts.", depends="M05 for push", done="Two separate accounts must be able to exchange messages and establish audio/video calls over LAN and WAN connections.",
   security="Short-lived TURN credentials, room membership checks", tests="Calls across NAT, network switch during a call", risks="Signaling backend licence and compatibility", rollback="Module flag", deliverables="Talk on every platform"),
 "M08": dict(weeks="W24 to W31, shared with M09", objective="Answers with sources, and actions only after approval.", depends="M03, M06", done="The brief sets no single test. Proposed: no answer cites a file the person cannot open, and no write happens without a stored approval.",
   security="Injection tests, consent per source, secret redaction, external models off by default", tests="Permission-change tests on the index; injection corpus; refusal without sources", risks="Prompt injection; weak local hardware", rollback="Turn the gateway off; delete the index", deliverables="Assistant, gateway, usage page"),
 "M09": dict(weeks="W24 to W31, shared with M08", objective="Extensions and automations with narrow permissions.", depends="M02, M08", done="The brief sets no single test. Proposed: an app can do nothing outside the permissions shown at installation.",
   security="Signed manifests, sandbox, scoped tokens", tests="Permission escape attempts; retry and duplicate delivery", risks="Third-party code quality", rollback="Disable one app without restarting", deliverables="Catalogue, SDK, automations"),
 "M10": dict(weeks="W30 to W34", objective="A person can install, back up, restore and update a server.", depends="M02, M03", done="A clean staging installation can be deployed, backed up, restored and upgraded without data loss.",
   security="Setup token used once, least-privilege host agent, encrypted backups", tests="Restore onto an empty machine, failed update", risks="A host agent needs strong rights", rollback="Automatic return to the last backup", deliverables="Compose bundle, administration"),
 "M11": dict(weeks="W33 to W39", objective="Decide with evidence whether to build an own storage engine.", depends="M10", done="Architecture decision gate: needs its own approval.",
   security="Threat model of the storage engine", tests="Migration integrity on a copy", risks="Scope of several years", rollback="Stay on the compatible provider", deliverables="Research report, prototype"),
 "M12": dict(weeks="W37 to W44", objective="A signed, documented, accessible 1.0.", depends="M02 to M10", done="The brief sets no single test. Proposed: every item of the production checklist has evidence.",
   security="External audit, dependency and image scan", tests="Load, regression, assistive technology", risks="Store review, certificates", rollback="Previous signed release stays available", deliverables="v1.0.0")}

# endpoints whose module arrives later than the first screen that can show them
LATER = {"/activity": "M06"}
