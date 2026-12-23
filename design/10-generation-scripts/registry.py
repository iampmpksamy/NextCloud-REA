"""Single source of truth: features, flows, screens. Everything in 07-implementation-plan is generated from here."""

MILESTONES = {
 "M01": ("Foundation, reference engineering and design approval", "v0.1.0"), "M02": ("Own server: accounts, devices and security", "v0.2.0"),
 "M03": ("Own drive, sharing and backup", "v0.3.0"), "M04": ("Windows and Linux native synchronization", "v0.4.0"),
 "M05": ("Android, iOS and tablets", "v0.5.0"), "M06": ("Productivity, Office and media", "v0.6.0"),
 "M07": ("Talk and collaboration", "v0.7.0"), "M08": ("Personal and business AI assistant", "v0.8.0"),
 "M09": ("App ecosystem and automation", "v0.9.0"), "M10": ("Server administration and NAS", "v0.10.0"),
 "M11": ("Bring files in and scale out", "v0.11.0"), "M12": ("Production release and distribution", "v1.0.0"),
}
# id | module | name | role | platforms | milestone | status | origin | priority | depends | acceptance
FEATURES = [dict(zip("id module name role platforms milestone status origin priority depends acceptance".split(), [c.strip() for c in l.split("|")])) for l in """
F-CONN-01|Connection|Enter the server address in an app|Anyone|win lnx and ios tab|M04|PLANNED|APPROVED|P0|F-AUTH-02|A typed address leads to one HTTPS server, or the app says what is wrong.
F-CONN-02|Connection|Guard for requests the server makes|System|web|M02|PARTIAL|APPROVED|P0||Backup targets, mail servers, remote images, webhooks, link previews and AI providers cannot reach private or metadata addresses unless an administrator allows the address.
F-CONN-03|Connection|Server check before sign-in|Anyone|win lnx and ios tab|M04|PLANNED|APPROVED|P0|F-CONN-01|Certificate, version and enabled modules are shown from the live answer.
F-CONN-04|Connection|Several servers and accounts|Member|web win lnx and ios tab|M02|PARTIAL|APPROVED|P1|F-AUTH-01|Switching account never shows data from the previous one.
F-CONN-05|Connection|Connection check|Member|web|M02|PARTIAL|APPROVED|P2|F-AUTH-01|Recent checks show latency and result with secrets removed.
F-AUTH-01|Identity|Sign in with username and password|Anyone|web|M02|PROTOTYPE|APPROVED|P0||A wrong name and a wrong password give the same answer in the same time; passwords are stored only as slow hashes.
F-AUTH-02|Identity|Connect an app with a code|Anyone|web win lnx and ios tab|M02|PROTOTYPE|APPROVED|P0|F-AUTH-01|The app never sees the password; it receives its own token after approval in a signed-in browser.
F-AUTH-03|Identity|Session list, expiry and sign-out|Member|web win lnx and ios tab|M02|IMPLEMENTED|APPROVED|P0|F-AUTH-01|Signing out ends the session at once on the server.
F-AUTH-04|Identity|Devices: see and revoke|Member|web win lnx and ios tab|M02|IMPLEMENTED|APPROVED|P0|F-AUTH-03|A revoked device cannot sync again without signing in.
F-AUTH-05|Identity|Second factor and passkeys|Member|web|M02|PLANNED|APPROVED|P1|F-AUTH-01|With a second factor on, a stolen password alone does not open the account.
F-AUTH-06|Identity|Forgotten password|Anyone|web|M02|PARTIAL|PROPOSED|P0|F-AUTH-01|An administrator can set a new password; a mailed link works once for 30 minutes; a command on the server machine rescues the only administrator.
F-AUTH-07|Identity|Personal and business workspaces|Member|web win lnx and ios tab|M02|PLANNED|APPROVED|P1|F-CONN-04|Workspace files belong to the workspace and stay when a member leaves; each workspace has its own members, rules, storage limit and assistant scope.
F-AUTH-08|Identity|Role-based access|Admin|web|M02|PROTOTYPE|APPROVED|P0|F-AUTH-07|Every API route checks a permission; hidden navigation is never the only control.
F-AUTH-09|Identity|Biometric app lock|Member|and ios tab|M05|PLANNED|APPROVED|P1|F-AUTH-01|After the lock delay, content is hidden until the device confirms the person.
F-DRV-01|Drive|Browse folders|Member|web win lnx and ios tab|M03|PROTOTYPE|APPROVED|P0|F-AUTH-01|Folder contents match the server; a failure never shows sample files.
F-DRV-02|Drive|List and grid views|Member|web and ios tab|M03|PLANNED|APPROVED|P1|F-DRV-01|The chosen view persists per account.
F-DRV-03|Drive|Upload with resume|Member|web and ios tab|M03|PROTOTYPE|APPROVED|P0|F-DRV-01|An interrupted 2 GB upload resumes without resending finished chunks.
F-DRV-04|Drive|Download and bulk actions|Member|web and ios tab|M03|PARTIAL|APPROVED|P0|F-DRV-01|A partial bulk failure lists which items failed and why.
F-DRV-05|Drive|Rename, move, copy, create|Member|web and ios tab|M03|PARTIAL|APPROVED|P0|F-DRV-01|A name clash asks before anything is replaced.
F-DRV-06|Drive|Favourites and tags|Member|web and ios tab|M03|PLANNED|APPROVED|P2|F-DRV-01|Changes appear on other devices after refresh.
F-DRV-07|Drive|Search and filters|Member|web and ios tab|M03|PLANNED|APPROVED|P1|F-DRV-01|Results only include files the person can open.
F-DRV-08|Drive|Trash and recovery|Member|web and ios|M03|PARTIAL|APPROVED|P0|F-DRV-05|Restore returns the item to its original folder or asks for a new one.
F-DRV-09|Drive|Version history|Member|web|M03|PARTIAL|APPROVED|P1|F-DRV-01|Restoring a version keeps the current one as a version.
F-DRV-10|Drive|Preview and details|Member|web and ios tab|M03|PLANNED|APPROVED|P1|F-DRV-01|Unsupported types offer download instead of an empty viewer.
F-DRV-11|Drive|Storage quota|Member|web and ios|M03|PROTOTYPE|APPROVED|P2|F-DRV-01|Used and total space match the server.
F-DRV-12|Drive|File locks|Member|web|M04|PLANNED|APPROVED|P1|F-DRV-05 F-AUTH-07|While one person holds a lock, nobody else can change the file through the web, an app, WebDAV or Office; the lock ends by itself.
F-SHR-01|Sharing|Share with people and workspaces|Member|web and ios tab|M03|PLANNED|APPROVED|P0|F-DRV-01|The recipient gets exactly the chosen permission.
F-SHR-02|Sharing|Public links|Member|web and ios|M03|PLANNED|APPROVED|P0|F-SHR-01|Expiry and password policy from the server are enforced in the form.
F-SHR-03|Sharing|Public link page|Guest|web|M03|PLANNED|APPROVED|P1|F-SHR-02|A guest sees only the shared item and no account navigation.
F-SYN-01|Sync|Two-way folder sync|Member|win lnx|M04|CONTRACT|APPROVED|P0|F-AUTH-04|A change on Windows reaches the server and a Linux client without data loss.
F-SYN-02|Sync|Choose what to sync|Member|win lnx|M04|PLANNED|APPROVED|P0|F-SYN-01|Unticking a folder removes the local copy only after confirmation.
F-SYN-03|Sync|Conflict detection and recovery|Member|web win lnx and ios tab|M04|CONTRACT|APPROVED|P0|F-SYN-01|Both versions always survive until the person chooses.
F-SYN-04|Sync|Offline queue and retry|Member|win lnx|M04|PLANNED|APPROVED|P0|F-SYN-01|Queued changes survive a restart.
F-SYN-05|Sync|Tray, notifications and autostart|Member|win lnx|M04|PLANNED|APPROVED|P1|F-SYN-01|Sync state is readable from the tray in words, not colour alone.
F-SYN-06|Sync|File manager integration|Member|win lnx|M04|PLANNED|APPROVED|P1|F-SYN-01|Status and share actions appear in the system file manager where supported.
F-SYN-07|Sync|Online-only files|Member|win|M04|PLANNED|APPROVED|P2|F-SYN-01|Feasibility gate: ships only if opening an online-only file is reliable.
F-SYN-08|Sync|Install, update and uninstall|Member|win lnx|M04|PLANNED|APPROVED|P0||Uninstall never deletes synced files without a separate choice.
F-SYN-09|Sync|Other apps through WebDAV|Member|web|M04|PLANNED|PROPOSED|P1|F-AUTH-04|Windows Explorer, Finder and file apps open the drive with a password that works only for that app.
F-MOB-01|Mobile|Offline files|Member|and ios tab|M05|PLANNED|APPROVED|P0|F-DRV-04|Files kept offline open without a network.
F-MOB-02|Mobile|Camera backup|Member|and ios|M05|PLANNED|APPROVED|P1|F-DRV-03|Backup obeys Wi-Fi and charging choices and says when the system paused it.
F-MOB-03|Mobile|System share sheet|Member|and ios|M05|PLANNED|APPROVED|P1|F-DRV-03|A file shared into the app lands in the chosen folder.
F-MOB-04|Mobile|System files provider|Member|and ios|M05|PLANNED|APPROVED|P2|F-MOB-01|Cloud files can be opened from other apps.
F-MOB-05|Mobile|Background transfer status|Member|and ios|M05|PLANNED|APPROVED|P0|F-DRV-03|A paused transfer names the system rule that paused it.
F-MOB-06|Mobile|Push notifications|Member|and ios tab|M05|PLANNED|APPROVED|P1|F-NTF-01|Without a push service the app still shows everything when it is opened; a push message holds no content.
F-MOB-07|Mobile|Adaptive tablet layouts|Member|tab|M05|PLANNED|APPROVED|P0|F-DRV-01|Two or three panes by width, never a stretched phone layout.
F-NTF-01|Core|Notification centre|Member|web win lnx and ios|M03|PLANNED|APPROVED|P1|F-AUTH-01|Each item opens the exact place it refers to.
F-ACT-01|Core|Activity history|Member|web|M06|PLANNED|APPROVED|P2|F-AUTH-01|Entries are filterable by type and person.
F-HOME-01|Core|Home|Member|web and ios tab|M03|PROTOTYPE|APPROVED|P1|F-AUTH-01|Shows only live data; a failed card says so.
F-SET-01|Core|Appearance, language and density|Member|web win lnx and ios tab|M01|PARTIAL|APPROVED|P1||Theme follows the system by default.
F-SET-02|Core|Account and profile|Member|web and ios tab|M02|PARTIAL|APPROVED|P1|F-AUTH-01|Name and picture are changed here and appear for everybody.
F-RDM-01|Core|Release status page|Anyone|web|M01|IMPLEMENTED|APPROVED|P3||Unreleased modules are never shown as working.
F-OFC-01|Office|Edit documents together|Member|web and ios tab|M06|PLANNED|APPROVED|P1|F-DRV-01|Shown only when the server has an office backend.
F-CAL-01|Calendar|Calendar and events|Member|web and ios tab|M06|PLANNED|APPROVED|P1|F-AUTH-01|Other calendar apps can connect through CalDAV, and no field gets lost.
F-CON-01|Contacts|Contacts|Member|web and ios tab|M06|PLANNED|APPROVED|P2|F-AUTH-01|Other contact apps can connect through CardDAV, and no field gets lost.
F-MAIL-01|Mail|Mail|Member|web and ios tab|M06|PLANNED|APPROVED|P2|F-AUTH-01|Works with an existing mailbox through IMAP and SMTP; remote images stay blocked until allowed.
F-NOTE-01|Notes|Notes|Member|web and ios tab|M06|PLANNED|APPROVED|P2|F-DRV-01|Notes stay plain Markdown files.
F-TASK-01|Tasks|Tasks|Member|web and ios tab|M06|PLANNED|APPROVED|P2|F-CAL-01|Due dates reach other apps through CalDAV.
F-BRD-01|Boards|Boards|Member|web and ios tab|M06|PLANNED|APPROVED|P2|F-AUTH-01|Cards move by drag and by keyboard.
F-PHO-01|Photos|Photo timeline|Member|web and ios tab|M06|PLANNED|APPROVED|P1|F-DRV-10|Ten thousand photos scroll without loading all previews.
F-MED-01|Photos|Music and video player|Member|web and ios tab|M06|PLANNED|APPROVED|P3|F-DRV-10|Playback seeks without downloading the whole file.
F-TLK-01|Talk|Messages and groups|Member|web and ios tab|M07|PLANNED|APPROVED|P1|F-AUTH-01|A message that failed to send stays visible with a retry.
F-TLK-02|Talk|Voice and video calls|Member|web and ios|M07|PLANNED|APPROVED|P1|F-TLK-01|A dropped call reconnects or says why it ended.
F-TLK-03|Talk|Screen sharing|Member|web|M07|PLANNED|APPROVED|P2|F-TLK-02|The presenter always sees that they are sharing.
F-TLK-04|Talk|Schedule meetings|Member|web|M07|PLANNED|APPROVED|P2|F-CAL-01|The invitation carries a working join link.
F-AI-01|Assistant|Ask about my files, with sources|Member|web and ios tab|M08|CONTRACT|APPROVED|P1|F-DRV-07|Every factual claim links to a passage the person can open.
F-AI-02|Assistant|Approve actions before they run|Member|web and ios tab|M08|CONTRACT|APPROVED|P0|F-AI-01|No change, share or send happens without a recorded approval.
F-AI-03|Assistant|Choose sources and consent|Member|web|M08|PLANNED|APPROVED|P0|F-AI-01|Nothing is indexed before the person selects it.
F-AI-04|Assistant|Model providers, usage and cost|Admin|web|M08|CONTRACT|APPROVED|P1|F-AUTH-08|External providers are off until an admin enables them.
F-AI-05|Assistant|Memory the person controls|Member|web|M08|PLANNED|APPROVED|P2|F-AI-01|Each remembered item can be read and deleted.
F-AI-06|Assistant|Extract fields from documents|Member|web|M08|PLANNED|APPROVED|P2|F-AI-01|Each value shows where it was read.
F-AI-07|Assistant|Meeting transcripts and summaries|Member|web|M08|PLANNED|APPROVED|P2|F-TLK-02 F-AI-02|Recording starts only after everyone in the call is told, and tasks are created only after approval.
F-AI-08|Assistant|Restricted tool connections (MCP)|Admin|web|M09|PLANNED|APPROVED|P2|F-AI-02 F-APP-02|A tool is unavailable until an admin allows it, and each write still needs approval.
F-AI-09|Assistant|Business assistant for a workspace|Member|web and ios tab|M08|PLANNED|APPROVED|P1|F-AI-01 F-AUTH-07|It answers only from sources the workspace shares and only from files the asking person can open, and never hints at others.
F-APP-01|Apps|App catalogue|Admin|web|M09|PLANNED|APPROVED|P2|F-AUTH-08|Unsigned or incompatible apps cannot be enabled.
F-APP-02|Apps|Permission review|Admin|web|M09|PLANNED|APPROVED|P0|F-APP-01|A new permission in an update needs a new approval.
F-FLW-01|Automation|Automations|Member|web and ios tab|M09|PLANNED|APPROVED|P2|F-DRV-05|Each run records its trigger, result and error.
F-FLW-02|Automation|Automation editor|Member|web|M09|PLANNED|APPROVED|P2|F-FLW-01|A test run changes nothing.
F-ADM-01|Administration|Server overview and health|Admin|web and ios|M10|PARTIAL|APPROVED|P1|F-AUTH-08|A failing service is named first, with its last good time.
F-ADM-02|Administration|People, roles and quotas|Admin|web|M02|PARTIAL|APPROVED|P0|F-AUTH-08|Removing a person asks what happens to their files.
F-ADM-03|Administration|Storage and NAS mounts|Admin|web|M10|PLANNED|APPROVED|P1|F-ADM-01|A mount is tested before it is saved.
F-ADM-04|Administration|Backup and restore|Admin|web|M03|PLANNED|APPROVED|P0|F-DRV-01|With the backup and its recovery key, an empty machine gives back every file with the same checksum, and no right that was withdrawn on the old server returns unnoticed.
F-ADM-05|Administration|Updates and rollback|Admin|web|M10|PLANNED|APPROVED|P0|F-ADM-04|No update starts before a new complete backup has passed its check; only its last short step stops writing.
F-ADM-06|Administration|Audit log|Admin|web|M02|PARTIAL|APPROVED|P0|F-AUTH-08|Entries cannot be edited, and secrets are never recorded.
F-ADM-07|Administration|Guided server setup|Owner|web|M02|PARTIAL|APPROVED|P1||Setup needs the code from the server's log and closes for good afterwards.
F-ADM-08|Administration|Bring files in|Admin|web|M11|PLANNED|PROPOSED|P2|F-ADM-03|Every imported file is compared by checksum, equal files in different places all arrive, and the source is never changed.
""".strip().splitlines()]

# id | name | features | entry | permission | precondition | success | alternates | failure & recovery | outcome
FLOWS = [dict(zip("id name features entry permission precondition success alternates failure outcome".split(), [c.strip() for c in l.split("|")])) for l in """
FL-CONN-01|Connect an app to the server|F-CONN-01 F-CONN-02 F-CONN-03 F-AUTH-02|First launch of an app, or Add account|None|Server is set up|Enter address; check certificate and version; app shows a code; approve in the browser; app continues|Scan the QR code, which only fills in the address|Bad address, certificate error or old version: stay on the form with the reason. Code expired: new code. Refused in the browser: the app says so and returns to the address|App has its own token in the system keystore
FL-AUTH-01|Sign in on the web|F-AUTH-01 F-AUTH-05 F-AUTH-06|Any page while signed out|None|Account exists|Enter name and password; second factor if turned on; return to the wanted page|Use a passkey; use a recovery code|Wrong entry: one neutral message. Too many tries: wait time shown. Forgotten: link by mail or ask an administrator. Only administrator locked out: reset command on the server machine|Session in a cookie that scripts cannot read
FL-AUTH-02|Return after the session ends|F-AUTH-03 F-AUTH-04|Any request answered with 401|Member|Had a session|Dialog over the current page; sign in; same place restored|Switch account; sign out|Device was revoked: say so, clear local tokens, start at sign in. Server was restored: say that instead, keep local files, then compare everything|Work continues where it stopped
FL-AUTH-03|Switch or add an account|F-CONN-04 F-AUTH-07|Account menu|Member|Signed in|Choose account; workspace reloads with that scope|Add account asks for its name and password|Target account expired: FL-AUTH-02 for it only|New active account, caches kept apart
FL-AUTH-04|Sign out or revoke a device|F-AUTH-03 F-AUTH-04|Settings, Security|Member|Signed in|Choose device; confirm; unsent edits named first; its token stops working|Sign out everywhere else|Server unreachable from the device: keep local data locked, finish on the next contact|Device can no longer connect
FL-DRV-01|Find and open a file|F-DRV-01 F-DRV-02 F-DRV-07 F-DRV-10 F-MOB-07 F-HOME-01 F-NTF-01|Files|Member|Signed in|Browse or search; open; preview|Filter by type, owner, date; open details|404: file moved, offer parent folder. 403: ask owner. Offline: cached list marked as saved copy|File is open
FL-DRV-02|Upload files|F-DRV-03 F-DRV-11|Upload button, drop, or share sheet|Create in folder|Space available|Choose; queue; chunks sent; verify; row appears|Pause and resume; upload a folder|Name clash: replace, keep both or skip. No space: name the shortfall. Network: retry with backoff, then manual|File stored, checksum matched
FL-DRV-03|Organise files|F-DRV-04 F-DRV-05 F-DRV-06 F-DRV-12|Row menu, selection bar, keyboard|Edit item|Item exists|Select; move, copy, rename or tag; toast with Undo|Bulk action|Locked: name the holder, offer a copy or a request. Changed since loaded: show current state, do nothing. Partial failure: list the items|Items updated
FL-DRV-04|Recover a file|F-DRV-08 F-DRV-09|Trash, or Versions in details|Edit item|Within retention|Pick item or version; restore; open location|Restore somewhere else|Original folder gone: ask for a folder. Permanent delete needs a typed confirmation|File is back, nothing overwritten
FL-SHR-01|Share a file|F-SHR-01 F-SHR-02 F-SHR-03 F-SYN-06|Share on an item|Share item|Sharing enabled|Pick people or link; set permission and expiry; share|Copy link; password; stop sharing|Policy requires password or expiry: field becomes required. Unknown person: offer link|Recipient has the chosen access
FL-SYN-01|Set up desktop sync|F-SYN-01 F-SYN-02 F-SYN-08 F-SYN-07|First launch on Windows or Linux|Member|Signed in|Choose local folder and cloud folders; review size; start|Existing files in folder: merge after review|Not enough disk: reduce selection. Folder not writable: choose another|Sync running, tray icon shown
FL-SYN-02|Sync continuously|F-SYN-01 F-SYN-04 F-SYN-05 F-SYN-09|File change locally or on server|Member|Sync set up|Detect; journal; compare; transfer; mark synced|Paused by person, metered network or battery saver|Offline: queue. Server error: backoff. New server generation: compare all files, upload what the server lacks, ask where both differ, delete nothing. Locked file: retry when released. Invalid name: ask to rename|Both sides equal
FL-SYN-03|Resolve a conflict|F-SYN-03|Conflict notification|Edit item|Both sides changed|Compare; keep mine, theirs or both; apply|Decide later: both copies stay|Item changed again: refresh the comparison|One agreed version, other kept in history
FL-SYN-04|Update or uninstall the desktop app|F-SYN-08|Update notice or system settings|Local user|Installed|Download; verify signature; install after sync pauses; restart|Later; uninstall|Bad signature: stop and discard. Install fails: previous version stays|Current version, or removed with files kept
FL-MOB-01|First run on a phone|F-CONN-01 F-AUTH-01 F-AUTH-09 F-MOB-06|App icon|None|Installed|Connect; sign in; choose lock; optional permissions in context|Skip lock and notifications|Permission refused: feature explains and links to system settings|Home
FL-MOB-02|Back up the camera roll|F-MOB-02 F-MOB-05|Photos, or Home card|Member|Photo access|Choose album and folder; set network rule; back up|Limited photo access|System paused it: say which rule, offer Run now. Low space: stop and name shortfall|Photos stored, status shown
FL-MOB-03|Use files offline|F-MOB-01 F-SYN-03|Keep offline on an item|Member|File readable|Download; open offline; edits queue; sync on return|Remove offline copy|Changed on both sides: FL-SYN-03|File usable without network
FL-MOB-04|Send into the app|F-MOB-03 F-MOB-04|System share sheet or Files|Member|Signed in|Pick folder; upload; done|New folder|App locked: unlock first. Signed out: keep file, sign in, continue|File in chosen folder
FL-PRD-01|Work with productivity modules|F-OFC-01 F-CAL-01 F-CON-01 F-MAIL-01 F-NOTE-01 F-TASK-01 F-BRD-01 F-ACT-01 F-PHO-01 F-MED-01|Navigation|Member|Module enabled on server|Open module; mail first asks for a mailbox; edit; saved to server|Read-only when permission is lower|Module missing: entry hidden, direct link explains. Save failed: keep draft, retry|Change stored on the server
FL-TLK-01|Message and call|F-TLK-01 F-TLK-02 F-TLK-03 F-TLK-04 F-AI-07|Talk, or notification|Member|Talk enabled|Open conversation; send; call; the other side rings on all devices; answer or decline; share screen; end|Schedule for later; join from link|Send failed: keep with retry. Nobody answers for 45 seconds: missed call in the conversation. No push: closed phone apps do not ring, and the caller is told. Call dropped: reconnect 30 s, then rejoin. No microphone: join listening|Message delivered, call ended
FL-AI-01|Ask and check the answer|F-AI-01 F-AI-03 F-AI-05 F-AI-06 F-AI-04 F-AI-08 F-AI-09|Assistant|Member|Sources chosen|Ask; retrieve permitted passages; answer with citations; open source|Limit to a folder; save as note|No source found: say so, do not guess. Provider down: offer another allowed model|Answer the person can verify
FL-AI-02|Approve an assistant action|F-AI-02|Assistant proposes a change|Edit affected items|Proposal valid|Review exact changes; approve; run; result recorded|Untick items; reject|Items changed since proposal: rebuild it. Partial failure: list and offer undo|Only approved changes applied, audit entry written
FL-SET-01|Change settings and check the connection|F-SET-01 F-SET-02 F-CONN-05 F-RDM-01|Account menu, Settings|Member|Signed in|Change a setting; it applies at once; saved to the account|Open diagnostics; see release status|Save failed: value returns to the stored one with a reason. Field managed by an administrator: say so|Setting stored and synced
FL-APP-01|Enable an app|F-APP-01 F-APP-02|Apps|Admin|Signed package|Review publisher and permissions; enable|Limit to workspaces; disable|Signature or version mismatch: cannot enable|App on with listed permissions
FL-FLW-01|Create an automation|F-FLW-01 F-FLW-02|Automations|Member|Permission on target|Choose trigger, condition, action; test; turn on|Start from template|Run failed: retry, then pause after 3 failures and notify|Automation active, runs logged
FL-ADM-01|Set up a server|F-ADM-07 F-ADM-03 F-ADM-08|docker compose up, then the setup address|Owner|Fresh install|Enter code from the log; create the first administrator, or restore from a backup instead; check the machine; address and HTTPS; storage; backup target and recovery key; finish|Tunnel or VPN instead of open port; bring files in later|Check failed: explain, retry that step; setup resumes where it stopped. Data folder and database do not match: refuse to start|Working server that needs no other server
FL-ADM-02|Manage people|F-ADM-02 F-AUTH-08 F-ADM-06|Administration, People|Admin|Signed in as admin|Add or edit; role; quota; save; audit entry|Set a new password for somebody|Last admin cannot be removed. Limit reached: say which|Access changed
FL-ADM-03|Back up, update, recover|F-ADM-01 F-ADM-04 F-ADM-05|Administration|Admin|Backup target set|Backup while people work; check it; stop writing for a last short backup; update; health check; done|Schedule; restore to a copy|Health check fails: roll back to backup. Backup incomplete: update blocked|Healthy server on a known version
FL-ADM-04|Restore after losing the machine|F-ADM-04 F-ADM-07|Setup page of an empty server|Owner|A backup and its recovery key|Enter setup code; choose the backup; enter recovery key; check every file; take over the server ID; start a new generation; the same person reviews who has access and sets a new administrator password, nobody else can sign in yet; server opens; everybody signs in again|Restore on the running server as a separate copy|Key wrong: nothing changes. Not enough space: said before it starts. A file is damaged: name it, offer the previous backup. Interrupted, or browser lost: a new setup code from the log and the recovery key let another browser continue and end the first one's access|Same files and people as in the backup, no old sessions
FL-WRK-01|Run a workspace|F-AUTH-07 F-AUTH-08 F-AI-09|Account menu, Workspaces|Member|Signed in|Create workspace; invite people; choose rules; share folders|Leave or hand over a workspace|Last owner cannot leave: name another first. Rule stricter than an existing link: list the links it ends|People work together under clear rules
""".strip().splitlines()]

STATES = [  # shared state patterns, referenced by screens instead of being redrawn per screen
 ("loading", "Loading", "Skeleton in the shape of the content after 300 ms; no spinner over content."), ("empty", "Empty", "Says what belongs here and offers the one action that adds it."),
 ("populated", "Populated", "Default design."), ("error", "Error", "Names the failure, keeps what was loaded, offers Retry."), ("success", "Success", "Toast with Undo where the action can be reversed."),
 ("offline", "Offline", "Saved copy stays readable and is labelled with its time."), ("disconnected", "Server unreachable", "Differs from offline: the network works, the server does not."),
 ("denied", "Permission denied", "Says who can grant access; never exposes the item name to people without access."), ("expired", "Session ended", "Dialog over the page; unsaved input is kept."),
 ("disabled", "Unavailable", "Control stays visible with the reason."), ("selected", "Selected", "Selection bar replaces the toolbar; count is announced."), ("editing", "Editing", "Inline field, Enter saves, Escape restores."),
 ("invalid", "Validation failure", "Summary first, then per-field text."), ("confirm", "Confirmation", "Only for actions that affect other people or cost time."), ("destructive", "Destructive warning", "Names the exact items; Cancel is focused first."),
 ("recovery", "Recovery", "Draft or transfer offered back after a crash or restart."), ("conflict", "Sync conflict", "Both versions kept and compared."),
]
# id | name | features | flows | milestone | route or navigation id | API | extra states | acceptance
_S = """
WEB-AUTH-001|Sign in|F-AUTH-01 F-AUTH-06|FL-AUTH-01|M02|/sign-in|POST /auth/login; POST /auth/passkey/start*; POST /auth/passkey/finish*|invalid|The message never says which of the two was wrong.
WEB-AUTH-005|Second factor|F-AUTH-05|FL-AUTH-01|M02|/sign-in (step 2)|POST /auth/second-factor*|invalid|A recovery code works where the phone is lost.
WEB-AUTH-006|Forgotten password|F-AUTH-06|FL-AUTH-01|M02|/sign-in/forgotten|POST /auth/password-reset*|success|The same answer appears whether the account exists or not.
WEB-AUTH-007|New password|F-AUTH-06|FL-AUTH-01|M02|/sign-in/new-password|POST /auth/password-reset/complete*|invalid expired|All sessions and devices of the account end.
WEB-AUTH-008|Confirm it is you|F-AUTH-01 F-AUTH-05|FL-AUTH-04 FL-ADM-02|M02|dialog:confirm|POST /auth/confirm*|invalid|Asked when the last sign-in is older than 10 minutes and the action is risky.
WEB-LINK-001|Connect a device|F-AUTH-02|FL-CONN-01|M02|/link|GET /devices/login/{code}; POST /devices/login/{code}/approve; DELETE /devices/login/{code}*|invalid success|Shows name, system and code before anything is allowed.
WEB-AUTH-003|Session ended|F-AUTH-03|FL-AUTH-02|M02|dialog:session-ended|GET /auth/session|expired|After signing in, the same page and input return.
WEB-AUTH-004|Account switcher|F-CONN-04 F-AUTH-07|FL-AUTH-03|M02|menu:account|GET /accounts*; POST /accounts/{id}/activate*; GET /workspaces*; POST /workspaces/{id}/activate*|expired|No data from the previous account remains visible.
WEB-DASH-001|Home|F-HOME-01 F-DRV-11|FL-DRV-01|M03|/dashboard|GET /auth/session; GET /files; GET /activity*|loading empty error|Each card loads and fails on its own.
WEB-FILES-001|Files, list|F-DRV-01 F-DRV-02|FL-DRV-01 FL-DRV-03|M03|/files|GET /files|loading empty error offline denied selected editing|Every row action works from the keyboard.
WEB-FILES-002|Files, grid|F-DRV-02|FL-DRV-01|M03|/files?view=grid|GET /files; GET /files/{id}/preview*|loading empty|Same order and selection as the list.
WEB-FILES-003|File details|F-DRV-10|FL-DRV-01|M03|/files/details|GET /files/{id}|loading|Closing returns focus to the row.
WEB-FILES-004|Upload queue|F-DRV-03 F-DRV-11|FL-DRV-02|M03|panel:uploads|POST /uploads; PUT /uploads/{id}; POST /uploads/{id}/complete|error success recovery|Queue survives navigation and offers resume after reload.
WEB-FILES-005|Search results|F-DRV-07|FL-DRV-01|M03|/search|GET /search*|loading empty|Filters are in the address, so results can be bookmarked.
WEB-FILES-006|Selection and bulk actions|F-DRV-04 F-DRV-05|FL-DRV-03|M03|/files (selection)|POST /files/batch*|selected confirm error|The count is announced; Escape clears.
WEB-FILES-007|Move or copy|F-DRV-05|FL-DRV-03|M03|dialog:move|POST /files/batch*|denied|Folders without create permission cannot be chosen.
WEB-FILES-008|Version history|F-DRV-09|FL-DRV-04|M03|/files/details?tab=versions|GET /files/{id}/versions*; POST /files/{id}/versions/{v}/restore*|empty confirm|Restoring keeps the current version.
WEB-FILES-009|Preview|F-DRV-10|FL-DRV-01|M03|/files/view/{id}|GET /files/{id}/content|loading error|Arrow keys move between files; Escape closes.
WEB-FILES-010|Favourites and tags|F-DRV-06|FL-DRV-03|M03|/favourites|GET /files?filter=favourites*; PUT /files/{id}/tags*|empty|Tags have text labels, not only colour.
WEB-FILES-011|Trash|F-DRV-08|FL-DRV-04|M03|/trash|GET /trash; POST /trash/{id}/restore; DELETE /trash/{id}|empty destructive|Permanent deletion names the items.
WEB-FILES-012|Resolve a conflict|F-SYN-03|FL-SYN-03|M04|/files/conflicts/{id}|GET /conflicts/{id}*; POST /conflicts/{id}/resolve*|conflict|Nothing is preselected.
WEB-FILES-013|Version chosen|F-SYN-03|FL-SYN-03|M04|/files/conflicts/{id}|GET /conflicts/{id}*; POST /conflicts/{id}/resolve*|conflict|Apply is available only after a choice.
WEB-FILES-014|Conflict resolved|F-SYN-03|FL-SYN-03|M04|/files/conflicts/{id} (done)|GET /files|success|Names both files that now exist.
WEB-FILES-015|Empty the trash|F-DRV-08|FL-DRV-04|M03|dialog:empty-trash|DELETE /trash/{id}|destructive|The button works only after the word is typed.
WEB-FILES-016|File is locked|F-DRV-12|FL-DRV-03|M04|dialog:locked|GET /files/{id}; PUT /files/{id}/lock*; DELETE /files/{id}/lock*|denied success|Names the holder and the end time; breaking a lock needs a reason and is logged.
WEB-SHARE-001|Share|F-SHR-01 F-SHR-02|FL-SHR-01|M03|dialog:share|GET /shares*; POST /shares*; PATCH /shares/{id}*; DELETE /shares/{id}*; GET /sharees*|invalid success|Server policy is shown in the form before submitting.
WEB-SHARE-002|Shared items|F-SHR-01|FL-SHR-01|M03|/shared|GET /shares*|empty|Shows direction: by me, with me, links.
WEB-SHARE-003|Public link page|F-SHR-03|FL-SHR-01|M03|/s/{token}|GET /public/{token}*; POST /public/{token}/unlock*|expired denied|No account navigation is present.
WEB-NOTIF-001|Notifications|F-NTF-01|FL-DRV-01|M03|panel:notifications|GET /notifications*; DELETE /notifications/{id}*|empty|Unread state has text as well as a dot.
WEB-ACT-001|Activity|F-ACT-01|FL-PRD-01|M06|/activity|GET /activity*|empty|Entries group by day and link to the item.
WEB-PHOTOS-001|Photo timeline|F-PHO-01|FL-PRD-01|M06|/photos|GET /photos/timeline*; GET /files/{id}/preview*|loading empty|Grid uses roving focus.
WEB-MEDIA-001|Player|F-MED-01|FL-PRD-01|M06|/media/{id}|GET /files/{id}/content|error|All controls are labelled and keyboard operable.
WEB-OFFICE-001|Document editor|F-OFC-01|FL-PRD-01|M06|/office/{id}|POST /office/session*|disconnected denied|Shows who is editing and whether the last change is saved.
WEB-CAL-001|Calendar, week|F-CAL-01|FL-PRD-01|M06|/calendar|GET /calendars*; GET /events*|empty|A list view offers the same content.
WEB-CAL-002|Edit event|F-CAL-01|FL-PRD-01|M06|dialog:event|PUT /events/{id}*|invalid conflict|Time zone is always visible.
WEB-CONTACTS-001|Contacts|F-CON-01|FL-PRD-01|M06|/contacts|GET /contacts*; PUT /contacts/{id}*|empty editing|List and card stay in step.
WEB-MAIL-001|Mail|F-MAIL-01|FL-PRD-01|M06|/mail|GET /mail/messages*; POST /mail/send*|empty error|Remote images are blocked with a clear way to allow them.
WEB-MAIL-002|Write a message|F-MAIL-01|FL-PRD-01|M06|/mail/new|POST /mail/drafts*; POST /mail/send*|invalid error|The draft is saved while typing; sending can be undone for 10 seconds.
WEB-MAIL-003|Connect a mailbox|F-MAIL-01|FL-PRD-01|M06|/settings/mail|POST /mail/accounts*; DELETE /mail/accounts/{id}*|invalid success|Both servers are tested before anything is saved; the password is stored encrypted.
WEB-NOTES-001|Notes|F-NOTE-01|FL-PRD-01|M06|/notes|GET /notes*; PUT /notes/{id}*|empty conflict|Draft is saved locally until stored.
WEB-TASKS-001|Tasks|F-TASK-01|FL-PRD-01|M06|/tasks|GET /tasks*; PUT /tasks/{id}*|empty|Completing a task can be undone.
WEB-BOARDS-001|Boards|F-BRD-01|FL-PRD-01|M06|/boards/{id}|GET /boards/{id}*; PATCH /cards/{id}*|empty|Cards move without dragging, by menu.
WEB-TALK-001|Conversations|F-TLK-01|FL-TLK-01|M07|/talk/{room}|GET /talk/rooms*; GET /talk/rooms/{id}/messages*; POST /talk/rooms/{id}/messages*|empty error|New messages do not steal focus.
WEB-TALK-002|Call|F-TLK-02 F-TLK-03|FL-TLK-01|M07|/talk/{room}/call|POST /talk/rooms/{id}/call*; WS /talk/signaling*|disconnected|Mute state is stated in text.
WEB-TALK-007|Incoming call|F-TLK-02|FL-TLK-01|M07|dialog:incoming-call|POST /talk/rooms/{id}/call*; WS /talk/signaling*|expired|Works by keyboard; answering on one device stops the ringing on the others.
WEB-TALK-003|Schedule a meeting|F-TLK-04|FL-TLK-01|M07|dialog:meeting|POST /talk/meetings*|invalid|Shows each person's free time only if they share it.
WEB-TALK-004|Meeting summary|F-AI-07|FL-TLK-01 FL-AI-02|M08|/talk/{room}/summary/{id}|GET /talk/meetings/{id}/summary*; POST /ai/proposals/{id}/decision*|empty confirm|Every point links to a time in the transcript.
WEB-TALK-005|Ask to record|F-AI-07 F-TLK-02|FL-TLK-01|M08|dialog:record|POST /talk/rooms/{id}/recording*|confirm|Recording cannot start until everyone has agreed.
WEB-TALK-006|Call being recorded|F-AI-07 F-TLK-02|FL-TLK-01|M08|/talk/{room}/call|DELETE /talk/rooms/{id}/recording*; WS /talk/signaling*|disconnected|Recording is stated in words the whole time.
WEB-AI-001|Assistant|F-AI-01 F-AI-05|FL-AI-01|M08|/assistant|POST /ai/chat*; GET /ai/conversations*; DELETE /ai/conversations/{id}*; GET /ai/memories*; DELETE /ai/memories/{id}*; GET /ai/citations/{id}*|empty error|Answers cite passages; no source means no claim.
WEB-AI-002|Approve an action|F-AI-02|FL-AI-02|M08|/assistant (proposal)|GET /ai/proposals/{id}*; POST /ai/proposals/{id}/decision*|confirm error|Lists every item that will change.
WEB-AI-003|Sources and consent|F-AI-03|FL-AI-01|M08|/assistant/sources|GET /ai/sources*; PUT /ai/sources*|empty|Nothing is selected by default.
WEB-AI-004|Models and usage|F-AI-04 F-AI-08|FL-AI-01|M08|/admin/ai|PUT /ai/providers*; GET /ai/usage*|error|States where data goes for each provider.
WEB-AI-005|Extracted fields|F-AI-06|FL-AI-01|M08|/assistant/extract/{id}|POST /ai/extractions*|invalid|Low-confidence fields need review before export.
WEB-AI-006|Result of an action|F-AI-02|FL-AI-02|M08|/assistant (result)|GET /ai/proposals/{id}*; POST /ai/proposals/{id}/undo*|error success|Every item shows whether it changed.
WEB-BIZ-001|Business assistant|F-AI-09|FL-AI-01 FL-WRK-01|M08|/workspaces/{id}/assistant|POST /ai/chat*; GET /ai/citations/{id}*|empty error denied|Says which workspace it answers for, and never hints at files the person cannot open.
WEB-BIZ-002|What the business assistant knows|F-AI-09 F-AI-03|FL-AI-01 FL-WRK-01|M08|/workspaces/{id}/assistant/sources|GET /ai/sources*; PUT /ai/sources*; PATCH /workspaces/{id}*|empty|Only owners change it; members can read it.
WEB-BIZ-003|Report with sources|F-AI-09 F-AI-02|FL-AI-02 FL-WRK-01|M08|/workspaces/{id}/assistant/reports/{id}|POST /ai/reports*; POST /ai/proposals/{id}/decision*|confirm error|Every figure opens the file it came from; nothing is sent without approval.
WEB-APPS-001|App catalogue|F-APP-01|FL-APP-01|M09|/apps|GET /apps*|empty|Publisher and permissions are visible before opening.
WEB-APPS-002|Review app permissions|F-APP-02|FL-APP-01|M09|dialog:app-permissions|POST /apps/{id}/enable*|denied confirm|Each permission is in plain words with its scope.
WEB-FLOW-001|Automations|F-FLW-01|FL-FLW-01|M09|/automations|GET /automations*|empty error|Failing automations sort first.
WEB-FLOW-002|Automation editor|F-FLW-02|FL-FLW-01|M09|/automations/{id}|PUT /automations/{id}*; POST /automations/{id}/test*|invalid|Works as a list without the canvas.
WEB-SETTINGS-001|Account|F-SET-02 F-AUTH-03|FL-SET-01 FL-AUTH-04|M02|/settings/account|GET /auth/session; POST /auth/logout; PATCH /account*|confirm|Risky changes open their own page and ask for the password.
WEB-SETTINGS-002|Appearance|F-SET-01|FL-SET-01|M01|/settings/appearance|GET /auth/session; PUT /account/preferences|success|Change applies at once and persists.
WEB-SETTINGS-003|Security and devices|F-AUTH-03 F-AUTH-04|FL-AUTH-04|M02|/settings/security|GET /devices; DELETE /devices/{id}; POST /devices/revoke-others|confirm|The current device is marked.
WEB-SETTINGS-004|Notification settings|F-NTF-01|FL-SET-01|M03|/settings/notifications|GET /auth/session; PUT /account/preferences|disabled|Blocked browser permission is explained.
WEB-SETTINGS-005|Turn on a second factor|F-AUTH-05|FL-AUTH-04|M02|/settings/security/second-factor|POST /account/second-factor*|invalid success|Recovery codes must be saved before it is active.
WEB-SETTINGS-007|Passkeys|F-AUTH-05|FL-AUTH-04|M02|/settings/security/passkeys|GET /account/passkeys*; POST /account/passkeys*; DELETE /account/passkeys/{id}*|empty confirm|Adding or removing one asks for the password.
WEB-SETTINGS-008|Change mail address|F-SET-02 F-AUTH-06|FL-SET-01|M02|/settings/account/mail|POST /account/email*; POST /account/email/confirm*|invalid success|The new address counts only after it was confirmed; the old one gets a notice.
WEB-SETTINGS-009|Change password|F-SET-02 F-AUTH-04|FL-SET-01|M02|/settings/account/password|POST /account/password|invalid success|Other devices are signed out; passkeys and app passwords can be removed in the same step.
WEB-SETTINGS-006|Other apps|F-SYN-09|FL-SYN-02|M04|/settings/apps|GET /account/app-passwords*; POST /account/app-passwords*; DELETE /account/app-passwords/{id}*|empty confirm|A password is shown once and works for one app. Calendar and contacts appear with M06.
WEB-WORK-001|Workspace|F-AUTH-07 F-AUTH-08|FL-WRK-01|M02|/workspaces/{id}|GET /workspaces/{id}*; PUT /workspaces/{id}/members*; PATCH /workspaces/{id}*|empty invalid|Every rule says whom it affects.
WEB-WORK-002|New workspace|F-AUTH-07|FL-WRK-01|M02|dialog:new-workspace|POST /workspaces*|invalid|Business rules are safe before anyone is invited.
WEB-DIAG-001|Connection check|F-CONN-05|FL-SET-01|M02|/diagnostics|GET /health|error|Export contains no secrets.
WEB-ABOUT-001|Release status|F-RDM-01|FL-SET-01|M01|/roadmap|GET /roadmap|error|Unreleased modules have no working controls.
ADMIN-SETUP-001|Prepare the server|F-ADM-07|FL-ADM-01|M02|/setup|GET /setup/checks*; PUT /setup/steps/{step}*|error recovery|The administrator can stop and continue later; the backup step arrives with M03.
ADMIN-SETUP-002|Setup code and first administrator|F-ADM-07|FL-ADM-01|M02|/setup/code|GET /setup; POST /setup|invalid|Setup cannot be opened without the code, or after an administrator exists.
ADMIN-RESTORE-001|Restore onto this new server|F-ADM-04 F-ADM-07|FL-ADM-04|M03|/setup/restore|POST /setup/restore*; GET /setup/restore*|invalid error recovery|Works on an empty machine with the backup, its recovery key and the setup code of that machine.
ADMIN-RESTORE-002|Who may still have access|F-ADM-04 F-AUTH-08|FL-ADM-04|M03|/setup/restore/access|GET /setup/restore/access*; POST /setup/restore/open*|error|Nobody can sign in until this review is finished; only the browser that last entered setup code and recovery key can do it.
ADMIN-OVERVIEW-001|Server overview|F-ADM-01|FL-ADM-03|M10|/admin|GET /admin/health*; GET /admin/status; POST /admin/jobs/{name}/restart*|error disconnected|Problems come before charts.
ADMIN-USERS-001|People|F-ADM-02|FL-ADM-02|M02|/admin/people|GET /admin/users; POST /admin/users|empty|Sortable by role, storage and last activity.
ADMIN-USERS-002|Edit person and role|F-ADM-02 F-AUTH-08|FL-ADM-02|M02|/admin/people/{id}|PATCH /admin/users/{id}; POST /admin/users/{id}/recover*; DELETE /admin/users/{id}*|invalid destructive|The last admin cannot be demoted.
ADMIN-MAIL-001|Outgoing mail|F-AUTH-06 F-ADM-07|FL-ADM-01|M02|/admin/mail|GET /admin/mail*; PUT /admin/mail*; POST /admin/mail/test*|invalid error|A test message must arrive before password links are offered.
ADMIN-STORAGE-001|Storage and mounts|F-ADM-03|FL-ADM-01|M10|/admin/storage|GET /admin/storage*; POST /admin/mounts/test*|error|A mount must pass its test before saving.
ADMIN-BACKUP-001|Backup and restore|F-ADM-04|FL-ADM-03|M03|/admin/backup|GET /admin/backups*; POST /admin/backups*; POST /admin/restores*|error destructive|Restore defaults to a copy.
ADMIN-BACKUP-003|Backup target and recovery key|F-ADM-04|FL-ADM-03|M03|/admin/backup/settings|GET /admin/backups/settings*; PUT /admin/backups/settings*; POST /admin/backups/recovery-key*|invalid error|Backups do not start before the owner has typed part of the saved key.
ADMIN-BACKUP-002|Check the restored copy|F-ADM-04|FL-ADM-03|M03|/admin/backup/restores/{id}|GET /admin/restores/{id}*; POST /admin/restores/{id}/promote*|error destructive|Replacing the live server needs a passed check and a recent sign-in; withdrawn rights stay withdrawn.
ADMIN-IMPORT-001|Bring files in|F-ADM-08|FL-ADM-01|M11|/admin/import|POST /admin/imports*; GET /admin/imports/{id}*|error success|A trial run shows what would happen first.
ADMIN-UPDATES-001|Updates and rollback|F-ADM-05|FL-ADM-03|M10|/admin/updates|GET /admin/updates*; POST /admin/updates*; POST /admin/rollback*|error disabled|Blocked with the reason when the backup is incomplete; a manual rollback lists what would be lost.
ADMIN-AUDIT-001|Audit log|F-ADM-06|FL-ADM-02|M02|/admin/audit|GET /admin/audit|empty|Newest first; filters, address, result and export are not in the prototype yet.
WIN-INSTALL-001|Install|F-SYN-08|FL-SYN-01|M04|installer|none (local)|error|Per-user install needs no administrator.
WIN-SETUP-001|Connect and sign in|F-CONN-01 F-AUTH-01 F-CONN-03 F-AUTH-02 F-AUTH-05|FL-CONN-01 FL-AUTH-01|M04|setup/connect|GET /server-info*; POST /devices/login; POST /devices/login/poll|invalid|Sign-in opens the default browser.
WIN-SETUP-002|Choose folders|F-SYN-02|FL-SYN-01|M04|setup/folders|GET /files; IPC sync.plan|error|Free space is compared before Start.
WIN-SETUP-003|Approve in the browser|F-AUTH-02|FL-CONN-01|M04|setup/approve|POST /devices/login; POST /devices/login/poll; Credential Manager|error|The code is large enough to compare; waiting can be cancelled.
WIN-MAIN-001|Main window|F-SYN-01 F-DRV-01|FL-SYN-02|M04|main/files|GET /files; IPC sync.status|loading offline|Menu, search and list are reachable by keyboard.
WIN-MAIN-002|Compact window|F-SYN-01|FL-SYN-02|M04|main (under 720 px)|IPC sync.status|offline|No horizontal scrolling at 480 px.
WIN-MAIN-003|Second window|F-DRV-10|FL-DRV-01|M04|window:preview|GET /files/{id}/content|loading|Closing it leaves the main window open.
WIN-SYNC-001|Sync activity|F-SYN-01 F-SYN-04|FL-SYN-02|M04|main/sync|GET /sync/scopes*; GET /sync/changes; IPC sync.activity|error offline recovery|Errors first, each with one action.
WIN-SYNC-002|Resolve a conflict|F-SYN-03|FL-SYN-03|M04|window:conflict|IPC sync.resolve|conflict|Both versions can be opened first.
WIN-SYNC-003|Choose what to sync|F-SYN-02 F-SYN-07|FL-SYN-01|M04|dialog:selective|GET /files; IPC sync.select|confirm|Says what is removed from this PC only.
WIN-SYNC-004|Version chosen|F-SYN-03|FL-SYN-03|M04|window:conflict|IPC sync.resolve|conflict|Apply is available only after a choice.
WIN-SYNC-005|Conflict resolved|F-SYN-03|FL-SYN-03|M04|window:conflict (done)|IPC sync.status|success|Names both files that now exist.
WIN-TRAY-001|Tray panel|F-SYN-05|FL-SYN-02|M04|tray|IPC sync.status|offline|State is stated in words.
WIN-SHELL-001|Explorer menu and save dialog|F-SYN-06|FL-SHR-01|M04|shell|IPC shell.status; POST /shares*|disabled|Only appears inside synced folders.
WIN-NOTIF-001|System notifications|F-SYN-05 F-NTF-01|FL-SYN-03|M04|toast|IPC notify|error|Actions work from the notification centre.
WIN-SETTINGS-001|Desktop settings|F-SYN-05 F-SET-01|FL-SYN-02|M04|main/settings|IPC settings.get; IPC settings.set|disabled|Autostart shows if the system turned it off.
WIN-ACCOUNT-001|Accounts and this device|F-CONN-04 F-AUTH-03 F-AUTH-04 F-AUTH-07|FL-AUTH-03 FL-AUTH-04|M04|main/accounts|GET /auth/session; POST /auth/logout; DELETE /devices/{id}; Credential Manager|confirm expired|Signing out says what happens to the files on this PC.
WIN-UPDATE-001|Update and uninstall|F-SYN-08|FL-SYN-04|M04|dialog:update|IPC update.check|error confirm|Files are kept unless a separate box is ticked.
LNX-INSTALL-001|Install and package choice|F-SYN-08|FL-SYN-01|M04|store or web|none (local)|error|Says what each package cannot do.
LNX-SETUP-001|Connect and sign in|F-CONN-01 F-AUTH-01 F-CONN-03 F-AUTH-02 F-AUTH-05|FL-CONN-01 FL-AUTH-01|M04|setup/connect|GET /server-info*; POST /devices/login; POST /devices/login/poll|invalid error|Missing Secret Service is explained; no plain-text fallback.
LNX-SETUP-002|Choose folders|F-SYN-02|FL-SYN-01|M04|setup/folders|GET /files; IPC sync.plan|error|Warns when the inotify limit is too low.
LNX-SETUP-003|Approve in the browser|F-AUTH-02|FL-CONN-01|M04|setup/approve|POST /devices/login; POST /devices/login/poll; Secret Service|error|The code is large enough to compare; waiting can be cancelled.
LNX-MAIN-001|Main window, GNOME|F-SYN-01 F-DRV-01|FL-SYN-02|M04|main/files|GET /files; IPC sync.status|loading offline|Header bar follows GNOME button side.
LNX-MAIN-002|Main window, KDE Plasma|F-SYN-01 F-DRV-01|FL-SYN-02|M04|main/files|GET /files; IPC sync.status|loading offline|Uses server-side decoration under KWin.
LNX-SYNC-001|Sync activity|F-SYN-01 F-SYN-04|FL-SYN-02|M04|main/sync|GET /sync/scopes*; GET /sync/changes; IPC sync.activity|error offline|Case-only name clashes are explained.
LNX-SYNC-002|Resolve a conflict|F-SYN-03|FL-SYN-03|M04|window:conflict|IPC sync.resolve|conflict|Both versions can be opened first.
LNX-SYNC-003|Choose what to sync|F-SYN-02|FL-SYN-01|M04|dialog:selective|GET /files; IPC sync.select|confirm|Says what is removed from this computer only.
LNX-SYNC-004|Version chosen|F-SYN-03|FL-SYN-03|M04|window:conflict|IPC sync.resolve|conflict|Apply is available only after a choice.
LNX-SYNC-005|Conflict resolved|F-SYN-03|FL-SYN-03|M04|window:conflict (done)|IPC sync.status|success|Names both files that now exist.
LNX-TRAY-001|Status menu and fallback|F-SYN-05|FL-SYN-02|M04|tray|IPC sync.status|disabled|Without a tray, closing keeps the app in the background and says so.
LNX-SHELL-001|File manager integration|F-SYN-06|FL-SHR-01|M04|shell|IPC shell.status|disabled|Nautilus and Dolphin entries match.
LNX-PERM-001|Sandbox folder access|F-SYN-01 F-SYN-08|FL-SYN-01|M04|portal|portal FileChooser; portal Background|denied|Refusal leaves the app usable for browsing.
LNX-NOTIF-001|System notifications|F-SYN-05 F-NTF-01|FL-SYN-03|M04|notification|IPC notify|error|Text alone is enough where actions are unsupported.
LNX-SETTINGS-001|Desktop settings|F-SYN-05 F-SET-01|FL-SYN-02|M04|main/settings|IPC settings.get; IPC settings.set|disabled|Shows display server and package type.
LNX-ACCOUNT-001|Accounts and this device|F-CONN-04 F-AUTH-03 F-AUTH-04 F-AUTH-07|FL-AUTH-03 FL-AUTH-04|M04|main/accounts|GET /auth/session; POST /auth/logout; DELETE /devices/{id}; Secret Service|confirm expired|Signing out says what happens to the files on this computer.
LNX-UPDATE-001|Update and uninstall|F-SYN-08|FL-SYN-04|M04|dialog:update|IPC update.check|confirm|Defers to the package manager when it owns updates.
AND-SPLASH-001|Launch|F-CONN-01|FL-MOB-01|M05|launch|none (local)|loading|Leaves within 500 ms of being ready.
AND-ONBOARD-001|Welcome|F-CONN-01|FL-MOB-01|M05|onboarding|none (local)|offline|One screen, no carousel.
AND-AUTH-001|Connect a server|F-CONN-01 F-AUTH-01 F-CONN-03 F-AUTH-02 F-AUTH-05|FL-CONN-01 FL-AUTH-01|M05|auth/server|GET /server-info*|invalid error|Shows the server's version and certificate state before anything else.
AND-AUTH-004|Compare the code|F-AUTH-02|FL-CONN-01|M05|auth/approve|POST /devices/login; POST /devices/login/poll; Custom Tab|error expired|The same code is on the phone and in the browser.
AND-AUTH-002|Unlock|F-AUTH-09|FL-MOB-01|M05|lock|BiometricPrompt|error|Device PIN is always available.
AND-AUTH-003|Choose a lock|F-AUTH-09|FL-MOB-01|M05|onboarding/lock|BiometricPrompt|error|Can be skipped.
AND-PERM-001|Permission in context|F-MOB-02 F-MOB-06|FL-MOB-02|M05|permission|system permission|denied|Asked only when the feature is used.
AND-HOME-001|Home|F-HOME-01|FL-DRV-01|M05|home|GET /files; GET /activity*|loading empty offline|Useful with nothing recent.
AND-FILES-001|Files|F-DRV-01 F-DRV-02 F-DRV-04|FL-DRV-01|M05|files|GET /files|loading empty error offline selected|System Back goes to the parent folder.
AND-FILES-002|File actions|F-DRV-05 F-SHR-01 F-MOB-01 F-DRV-04 F-DRV-06|FL-DRV-03 FL-SHR-01|M05|sheet:file|POST /files/batch*; POST /shares*|disabled|Destructive action is last and separated.
AND-FILES-003|Offline files|F-MOB-01|FL-MOB-03|M05|offline|local cache; GET /files|offline conflict empty|Shows size used and time saved.
AND-FILES-004|Preview and details|F-DRV-10|FL-DRV-01|M05|files/view/{id}|GET /files/{id}/content; GET /files/{id}; system viewer intents|loading error|Swipe moves between files; buttons do the same.
AND-FILES-005|Trash|F-DRV-08|FL-DRV-04|M05|trash|GET /trash; POST /trash/{id}/restore|empty destructive|Restore is the first action; deletion names the items.
AND-FILES-006|Empty the trash|F-DRV-08|FL-DRV-04|M05|sheet:empty-trash|DELETE /trash/{id}|destructive|The button works only after the word is typed.
AND-FILES-007|In the system file picker|F-MOB-04|FL-MOB-04|M05|DocumentsProvider|DocumentsProvider; GET /files|disabled expired|Signed-out state is explained inside the picker.
AND-SYNC-001|Resolve a conflict|F-SYN-03|FL-SYN-03 FL-MOB-03|M05|conflict/{id}|GET /conflicts/{id}*; POST /conflicts/{id}/resolve*|conflict|Nothing is preselected.
AND-SYNC-002|Version chosen|F-SYN-03|FL-SYN-03 FL-MOB-03|M05|conflict/{id}|GET /conflicts/{id}*; POST /conflicts/{id}/resolve*|conflict|Apply is available only after a choice.
AND-SYNC-003|Conflict resolved|F-SYN-03|FL-SYN-03 FL-MOB-03|M05|conflict/{id} (done)|GET /files|success|Names both files that now exist.
AND-UPLOAD-001|Add to this folder|F-DRV-03|FL-DRV-02|M05|sheet:add|POST /uploads|error|Uses the system photo and document pickers.
AND-SEARCH-001|Search|F-DRV-07|FL-DRV-01|M05|search|GET /search*|empty loading|Recent searches can be cleared.
AND-BACKUP-001|Camera backup|F-MOB-02|FL-MOB-02|M05|photos/backup|POST /uploads; WorkManager|disabled error|States the rule that is holding it.
AND-BACKUP-002|Set up camera backup|F-MOB-02|FL-MOB-02 FL-MOB-01|M05|photos/backup/setup|system permission|disabled|Nothing uploads before the person turns it on.
AND-TRANSFER-001|Transfers and battery limits|F-MOB-05|FL-MOB-02|M05|transfers|WorkManager; POST /uploads|error recovery|Names Doze, data saver or battery saver.
AND-SHARE-001|Save from another app|F-MOB-03|FL-MOB-04|M05|share-target|POST /uploads|expired|File is kept if sign-in is needed.
AND-SHARE-002|Share with people or a link|F-SHR-01 F-SHR-02|FL-SHR-01|M05|share/{id}|GET /shares*; POST /shares*; PATCH /shares/{id}*; DELETE /shares/{id}*; GET /sharees*|invalid success|Server policy is shown before submitting.
AND-PHOTOS-001|Photos|F-PHO-01|FL-PRD-01|M06|photos|GET /photos/timeline*|empty loading|Date headings are announced.
AND-TALK-001|Conversations|F-TLK-01|FL-TLK-01|M07|talk|GET /talk/rooms*|empty|Unread count is part of the row's name.
AND-TALK-002|Conversation|F-TLK-01|FL-TLK-01|M07|talk/{room}|GET /talk/rooms/{id}/messages*; POST /talk/rooms/{id}/messages*|error|Composer stays above the keyboard.
AND-AI-001|Assistant|F-AI-01 F-AI-02|FL-AI-01 FL-AI-02|M08|assistant|POST /ai/chat*; POST /ai/proposals/{id}/decision*|error confirm|Citations open the file at the passage.
AND-AI-002|Result of an action|F-AI-02|FL-AI-02|M08|assistant (result)|GET /ai/proposals/{id}*; POST /ai/proposals/{id}/undo*|error success|Every item shows whether it changed.
AND-NOTIF-001|System notifications|F-MOB-06 F-NTF-01|FL-DRV-01|M05|system shade|FCM or UnifiedPush; GET /notifications*|disabled|Channels let each type be silenced.
AND-NOTIF-002|Notifications in the app|F-NTF-01 F-MOB-06|FL-DRV-01|M05|notifications|GET /notifications*; DELETE /notifications/{id}*|empty disabled|Complete without any push service.
AND-SETTINGS-001|Settings|F-SET-01 F-AUTH-09 F-MOB-02 F-AUTH-03 F-AUTH-04|FL-AUTH-04|M05|settings|GET /auth/session; PUT /account/preferences|disabled|Follows system font size to 200%.
AND-PROFILE-001|Account|F-SET-02 F-CONN-04 F-AUTH-07 F-DRV-11|FL-AUTH-03|M05|account|GET /auth/session; POST /auth/logout|expired|Sign-out says what happens to offline files.
AND-PROFILE-002|Sign out|F-SET-02 F-AUTH-03 F-MOB-01|FL-AUTH-04|M05|sheet:sign-out|POST /auth/logout|confirm offline|Edits not uploaded yet are named before anything is removed.
AND-PROFILE-003|Accounts on this phone|F-CONN-04 F-AUTH-07|FL-AUTH-03|M05|sheet:accounts|GET /accounts*; POST /accounts/{id}/activate*; GET /workspaces*|expired|Offline files of each account stay apart.
AND-MODULES-001|All apps|F-HOME-01|FL-PRD-01|M06|apps|GET /modules*|empty|A module that is turned off is missing, not greyed out.
AND-MAIL-001|Inbox|F-MAIL-01|FL-PRD-01|M06|mail|GET /mail/messages*|empty error offline|Unread is part of the row's name.
AND-MAIL-002|Message|F-MAIL-01|FL-PRD-01|M06|mail/{id}|GET /mail/messages*; POST /mail/send*|error|Remote images stay blocked until allowed.
AND-MAIL-003|Write a message|F-MAIL-01|FL-PRD-01|M06|mail/new|POST /mail/drafts*; POST /mail/send*|invalid offline|The draft stays on the phone until the server has it.
AND-CAL-001|Calendar, day|F-CAL-01|FL-PRD-01|M06|calendar|GET /events*; PUT /events/{id}*|empty|The day is a list, so it reads well at every text size.
AND-CONTACTS-001|Contacts|F-CON-01|FL-PRD-01|M06|contacts|GET /contacts*|empty offline|Search finds names, companies and numbers.
AND-CONTACTS-002|Contact|F-CON-01|FL-PRD-01|M06|contacts/{id}|GET /contacts*; PUT /contacts/{id}*|editing|Call and message have text names.
AND-NOTES-001|Notes|F-NOTE-01|FL-PRD-01|M06|notes|GET /notes*|empty offline|Notes open without a network.
AND-NOTES-002|Edit note|F-NOTE-01|FL-PRD-01|M06|notes/{id}|PUT /notes/{id}*|conflict|Text is kept on the phone until the server has it.
AND-TASKS-001|Tasks|F-TASK-01|FL-PRD-01|M06|tasks|GET /tasks*; PUT /tasks/{id}*|empty|Completing a task can be undone.
AND-BOARDS-001|Board, one list at a time|F-BRD-01|FL-PRD-01|M06|boards/{id}|GET /boards/{id}*; PATCH /cards/{id}*|empty|Cards move with a menu; dragging is an extra.
AND-OFFICE-001|Read and edit a document|F-OFC-01|FL-PRD-01|M06|office/{id}|POST /office/session*|disconnected|Opens for reading; editing is a clear step.
AND-MEDIA-001|Player|F-MED-01|FL-PRD-01|M06|media/{id}|GET /files/{id}/content|error|Lock screen controls work.
AND-FLOW-001|Automations|F-FLW-01|FL-FLW-01|M09|automations|GET /automations*; PUT /automations/{id}*|empty error|On, off and the last error; editing is on the web.
AND-TALK-003|Call|F-TLK-02|FL-TLK-01|M07|talk/{room}/call|POST /talk/rooms/{id}/call*; WS /talk/signaling*|disconnected|Mute state is stated in text.
AND-TALK-004|Incoming call|F-TLK-02 F-MOB-06|FL-TLK-01|M07|talk/incoming|full-screen notification; POST /talk/rooms/{id}/call*; WS /talk/signaling*|expired denied|Missed calls are listed; without push the app says that it cannot ring while closed.
AND-BIZ-001|Business assistant|F-AI-09|FL-AI-01 FL-WRK-01|M08|workspace/assistant|POST /ai/chat*|empty error denied|The workspace name is always visible.
AND-WORK-001|Workspace|F-AUTH-07|FL-WRK-01|M05|workspace|GET /workspaces/{id}*|empty|Shows members and rules; owners change them on the web.
AND-ADMIN-001|Server health|F-ADM-01|FL-ADM-03|M10|admin|GET /admin/status; GET /admin/health*; POST /admin/jobs/{name}/restart*|error|Problems first, with what to do.
IOS-ONBOARD-001|Welcome|F-CONN-01|FL-MOB-01|M05|onboarding|none (local)|offline|Content respects the safe areas.
IOS-AUTH-001|Connect a server|F-CONN-01 F-AUTH-01 F-CONN-03 F-AUTH-02 F-AUTH-05|FL-CONN-01 FL-AUTH-01|M05|auth/server|GET /server-info*|invalid error|Shows the server's version and certificate state before anything else.
IOS-AUTH-004|Compare the code|F-AUTH-02|FL-CONN-01|M05|auth/approve|POST /devices/login; POST /devices/login/poll; ASWebAuthenticationSession|error expired|The same code is on the phone and in the browser.
IOS-AUTH-002|Unlock with Face ID|F-AUTH-09|FL-MOB-01|M05|lock|LocalAuthentication|error|Passcode is offered after one failure.
IOS-AUTH-003|Choose a lock|F-AUTH-09|FL-MOB-01|M05|onboarding/lock|LocalAuthentication|error|Can be skipped.
IOS-PERM-001|Permission in context|F-MOB-02 F-MOB-06|FL-MOB-02|M05|permission|system permission|denied|Limited photo access is a supported choice.
IOS-HOME-001|Home|F-HOME-01|FL-DRV-01|M05|home|GET /files; GET /activity*|loading empty offline|Large title collapses on scroll.
IOS-FILES-001|Files|F-DRV-01 F-DRV-02 F-DRV-04|FL-DRV-01|M05|files|GET /files|loading empty error offline selected|Swipe actions also exist in the menu.
IOS-FILES-002|File actions|F-DRV-05 F-SHR-01 F-MOB-01 F-DRV-04 F-DRV-06|FL-DRV-03 FL-SHR-01|M05|sheet:file|POST /files/batch*; POST /shares*|disabled|Sheet has medium and large detents.
IOS-FILES-003|In the Files app|F-MOB-04|FL-MOB-04|M05|FileProvider|FileProvider; GET /files|disabled expired|Signed-out state is explained inside Files.
IOS-FILES-004|Offline files|F-MOB-01|FL-MOB-03|M05|offline|local cache; GET /files|offline conflict empty|Shows size used and time saved.
IOS-FILES-005|Preview and details|F-DRV-10|FL-DRV-01|M05|files/view/{id}|GET /files/{id}/content; GET /files/{id}; QuickLook|loading error|Swipe moves between files; buttons do the same.
IOS-FILES-006|Trash|F-DRV-08|FL-DRV-04|M05|trash|GET /trash; POST /trash/{id}/restore|empty destructive|Restore is the first action; deletion names the items.
IOS-FILES-007|Empty the trash|F-DRV-08|FL-DRV-04|M05|sheet:empty-trash|DELETE /trash/{id}|destructive|The button works only after the word is typed.
IOS-SYNC-001|Resolve a conflict|F-SYN-03|FL-SYN-03 FL-MOB-03|M05|conflict/{id}|GET /conflicts/{id}*; POST /conflicts/{id}/resolve*|conflict|Nothing is preselected.
IOS-SYNC-002|Version chosen|F-SYN-03|FL-SYN-03 FL-MOB-03|M05|conflict/{id}|GET /conflicts/{id}*; POST /conflicts/{id}/resolve*|conflict|Apply is available only after a choice.
IOS-SYNC-003|Conflict resolved|F-SYN-03|FL-SYN-03 FL-MOB-03|M05|conflict/{id} (done)|GET /files|success|Names both files that now exist.
IOS-UPLOAD-001|Add to this folder|F-DRV-03|FL-DRV-02|M05|menu:add|POST /uploads; PHPicker|error|Photo picker needs no library permission.
IOS-SEARCH-001|Search|F-DRV-07|FL-DRV-01|M05|search|GET /search*|empty loading|Scope control sits under the field.
IOS-BACKUP-001|Camera backup|F-MOB-02|FL-MOB-02|M05|photos/backup|POST /uploads; BGProcessingTask|disabled error|Explains that iOS decides when it runs.
IOS-BACKUP-002|Set up camera backup|F-MOB-02|FL-MOB-02 FL-MOB-01|M05|photos/backup/setup|system permission|disabled|Nothing uploads before the person turns it on.
IOS-TRANSFER-001|Transfers|F-MOB-05|FL-MOB-02|M05|transfers|background URLSession|error recovery|Says when the app must stay open.
IOS-SHARE-001|Share sheet|F-MOB-03|FL-MOB-04|M05|share extension|POST /uploads|expired|Works within the extension memory limit.
IOS-SHARE-002|Share with people or a link|F-SHR-01 F-SHR-02|FL-SHR-01|M05|share/{id}|GET /shares*; POST /shares*; PATCH /shares/{id}*; DELETE /shares/{id}*; GET /sharees*|invalid success|Server policy is shown before submitting.
IOS-PHOTOS-001|Photos|F-PHO-01|FL-PRD-01|M06|photos|GET /photos/timeline*|empty loading|VoiceOver reads date and place, not file names.
IOS-TALK-001|Conversations|F-TLK-01|FL-TLK-01|M07|talk|GET /talk/rooms*|empty|Unread count is part of the row's name.
IOS-TALK-002|Conversation|F-TLK-01|FL-TLK-01|M07|talk/{room}|GET /talk/rooms/{id}/messages*; POST /talk/rooms/{id}/messages*|error|Composer follows the keyboard.
IOS-AI-001|Assistant|F-AI-01 F-AI-02|FL-AI-01 FL-AI-02|M08|assistant|POST /ai/chat*; POST /ai/proposals/{id}/decision*|error confirm|Citations open the file at the passage.
IOS-AI-002|Result of an action|F-AI-02|FL-AI-02|M08|assistant (result)|GET /ai/proposals/{id}*; POST /ai/proposals/{id}/undo*|error success|Every item shows whether it changed.
IOS-NOTIF-001|System notifications|F-MOB-06 F-NTF-01|FL-DRV-01|M05|system|APNs; GET /notifications*|disabled|Previews follow the system privacy setting.
IOS-NOTIF-002|Notifications in the app|F-NTF-01 F-MOB-06|FL-DRV-01|M05|notifications|GET /notifications*; DELETE /notifications/{id}*|empty disabled|Complete without any push service.
IOS-SETTINGS-001|Settings|F-SET-01 F-AUTH-09 F-MOB-02 F-AUTH-03 F-AUTH-04|FL-AUTH-04|M05|settings|GET /auth/session; PUT /account/preferences|disabled|Supports the largest Dynamic Type size.
IOS-PROFILE-001|Account|F-SET-02 F-CONN-04 F-AUTH-07 F-DRV-11|FL-AUTH-03|M05|account|GET /auth/session; POST /auth/logout|expired|Sign-out says what happens to offline files.
IOS-PROFILE-002|Sign out|F-SET-02 F-AUTH-03 F-MOB-01|FL-AUTH-04|M05|sheet:sign-out|POST /auth/logout|confirm offline|Edits not uploaded yet are named before anything is removed.
IOS-PROFILE-003|Accounts on this phone|F-CONN-04 F-AUTH-07|FL-AUTH-03|M05|sheet:accounts|GET /accounts*; POST /accounts/{id}/activate*; GET /workspaces*|expired|Offline files of each account stay apart.
IOS-MODULES-001|All apps|F-HOME-01|FL-PRD-01|M06|apps|GET /modules*|empty|A module that is turned off is missing, not greyed out.
IOS-MAIL-001|Inbox|F-MAIL-01|FL-PRD-01|M06|mail|GET /mail/messages*|empty error offline|Unread is part of the row's name.
IOS-MAIL-002|Message|F-MAIL-01|FL-PRD-01|M06|mail/{id}|GET /mail/messages*; POST /mail/send*|error|Remote images stay blocked until allowed.
IOS-MAIL-003|Write a message|F-MAIL-01|FL-PRD-01|M06|mail/new|POST /mail/drafts*; POST /mail/send*|invalid offline|The draft stays on the phone until the server has it.
IOS-CAL-001|Calendar, day|F-CAL-01|FL-PRD-01|M06|calendar|GET /events*; PUT /events/{id}*|empty|The day is a list, so it reads well at every text size.
IOS-CONTACTS-001|Contacts|F-CON-01|FL-PRD-01|M06|contacts|GET /contacts*|empty offline|Search finds names, companies and numbers.
IOS-CONTACTS-002|Contact|F-CON-01|FL-PRD-01|M06|contacts/{id}|GET /contacts*; PUT /contacts/{id}*|editing|Call and message have text names.
IOS-NOTES-001|Notes|F-NOTE-01|FL-PRD-01|M06|notes|GET /notes*|empty offline|Notes open without a network.
IOS-NOTES-002|Edit note|F-NOTE-01|FL-PRD-01|M06|notes/{id}|PUT /notes/{id}*|conflict|Text is kept on the iPhone until the server has it.
IOS-TASKS-001|Tasks|F-TASK-01|FL-PRD-01|M06|tasks|GET /tasks*; PUT /tasks/{id}*|empty|Completing a task can be undone.
IOS-BOARDS-001|Board, one list at a time|F-BRD-01|FL-PRD-01|M06|boards/{id}|GET /boards/{id}*; PATCH /cards/{id}*|empty|Cards move with a menu; dragging is an extra.
IOS-OFFICE-001|Read and edit a document|F-OFC-01|FL-PRD-01|M06|office/{id}|POST /office/session*|disconnected|Opens for reading; editing is a clear step.
IOS-MEDIA-001|Player|F-MED-01|FL-PRD-01|M06|media/{id}|GET /files/{id}/content|error|Lock screen controls work.
IOS-FLOW-001|Automations|F-FLW-01|FL-FLW-01|M09|automations|GET /automations*; PUT /automations/{id}*|empty error|On, off and the last error; editing is on the web.
IOS-TALK-003|Call|F-TLK-02|FL-TLK-01|M07|talk/{room}/call|POST /talk/rooms/{id}/call*; WS /talk/signaling*|disconnected|Mute state is stated in text.
IOS-TALK-004|Incoming call|F-TLK-02 F-MOB-06|FL-TLK-01|M07|talk/incoming|CallKit; POST /talk/rooms/{id}/call*; WS /talk/signaling*|expired denied|Missed calls are listed; without push the app says that it cannot ring while closed.
IOS-BIZ-001|Business assistant|F-AI-09|FL-AI-01 FL-WRK-01|M08|workspace/assistant|POST /ai/chat*|empty error denied|The workspace name is always visible.
IOS-WORK-001|Workspace|F-AUTH-07|FL-WRK-01|M05|workspace|GET /workspaces/{id}*|empty|Shows members and rules; owners change them on the web.
IOS-ADMIN-001|Server health|F-ADM-01|FL-ADM-03|M10|admin|GET /admin/status; GET /admin/health*; POST /admin/jobs/{name}/restart*|error|Problems first, with what to do.
TAB-DASHBOARD-001|Home, landscape|F-HOME-01 F-MOB-07|FL-DRV-01|M05|home|GET /files; GET /activity*|loading empty|Rail navigation at 600 dp and above.
TAB-FILES-001|Files, three panes|F-DRV-01 F-MOB-07|FL-DRV-01|M05|files|GET /files; GET /files/{id}|loading empty selected|Selecting a file fills the detail pane.
TAB-FILES-002|Files, portrait|F-DRV-01 F-MOB-07|FL-DRV-01|M05|files|GET /files|loading empty|Rotation keeps folder, selection and scroll.
TAB-FILES-003|Preview|F-DRV-10 F-MOB-07|FL-DRV-01|M05|files/{id}|GET /files/{id}/content|loading error|Close returns to the same place in the list.
TAB-SHARE-001|Share|F-SHR-01 F-SHR-02 F-MOB-07|FL-SHR-01|M05|share/{id}|GET /shares*; POST /shares*; PATCH /shares/{id}*; DELETE /shares/{id}*|invalid success|A link can be turned off here.
TAB-SYNC-001|Resolve a conflict|F-SYN-03 F-MOB-07|FL-SYN-03|M05|conflict/{id}|GET /conflicts/{id}*; POST /conflicts/{id}/resolve*|conflict|Nothing is preselected.
TAB-SYNC-002|Version chosen|F-SYN-03 F-MOB-07|FL-SYN-03|M05|conflict/{id}|GET /conflicts/{id}*; POST /conflicts/{id}/resolve*|conflict|Apply is available only after a choice.
TAB-SYNC-003|Conflict resolved|F-SYN-03 F-MOB-07|FL-SYN-03|M05|conflict/{id} (done)|GET /files|success|Names both files that now exist.
TAB-PHOTOS-001|Photos|F-PHO-01 F-MOB-07|FL-PRD-01|M06|photos|GET /photos/timeline*|empty|Column count follows width.
TAB-TALK-001|Talk, two panes|F-TLK-01 F-MOB-07|FL-TLK-01|M07|talk|GET /talk/rooms*; GET /talk/rooms/{id}/messages*|empty|List stays while reading.
TAB-AI-001|Assistant beside a file|F-AI-01 F-AI-02 F-MOB-07|FL-AI-01 FL-AI-02|M08|assistant|POST /ai/chat*|error confirm|Citation scrolls the open document.
TAB-AI-002|Result of an action|F-AI-02 F-MOB-07|FL-AI-02|M08|assistant (result)|GET /ai/proposals/{id}*; POST /ai/proposals/{id}/undo*|error success|Every item shows whether it changed.
TAB-SETTINGS-001|Settings|F-SET-01 F-MOB-07|FL-AUTH-04|M05|settings|GET /auth/session; PUT /account/preferences|disabled|List and detail on one screen.
TAB-PROFILE-001|Account and more|F-SET-02 F-CONN-04 F-AUTH-07 F-AUTH-03 F-DRV-08 F-DRV-11 F-ADM-01 F-MOB-07|FL-AUTH-03 FL-AUTH-04|M05|account|GET /auth/session; GET /accounts*; POST /auth/logout|expired|Every page of the phone app without a tablet design is reached from here and opens in the right pane.
TAB-MODULES-001|All apps|F-HOME-01 F-MOB-07|FL-PRD-01|M06|apps|GET /modules*|empty|A module that is turned off is missing, not greyed out.
TAB-MAIL-001|Mail, list and message|F-MAIL-01 F-MOB-07|FL-PRD-01|M06|mail|GET /mail/messages*; POST /mail/send*|empty error|The list stays while reading.
TAB-CAL-001|Calendar, week and day|F-CAL-01 F-MOB-07|FL-PRD-01|M06|calendar|GET /calendars*; GET /events*|empty|The day list has the same content as the week.
TAB-CONTACTS-001|Contacts|F-CON-01 F-MOB-07|FL-PRD-01|M06|contacts|GET /contacts*; PUT /contacts/{id}*|empty|List and card stay in step.
TAB-TASKS-001|Tasks|F-TASK-01 F-MOB-07|FL-PRD-01|M06|tasks|GET /tasks*; PUT /tasks/{id}*|empty|Completing a task can be undone.
TAB-BOARDS-001|Board|F-BRD-01 F-MOB-07|FL-PRD-01|M06|boards/{id}|GET /boards/{id}*; PATCH /cards/{id}*|empty|Cards also move with a menu.
TAB-OFFICE-001|Document|F-OFC-01 F-MOB-07|FL-PRD-01|M06|office/{id}|POST /office/session*|disconnected|Shows who is editing and whether it is saved.
TAB-MEDIA-001|Player and list|F-MED-01 F-MOB-07|FL-PRD-01|M06|media/{id}|GET /files/{id}/content|error|All controls are labelled.
TAB-FLOW-001|Automations|F-FLW-01 F-MOB-07|FL-FLW-01|M09|automations|GET /automations*; PUT /automations/{id}*|empty error|List and last runs on one screen.
TAB-BIZ-001|Business assistant|F-AI-09 F-MOB-07|FL-AI-01 FL-WRK-01|M08|workspace/assistant|POST /ai/chat*; GET /ai/sources*|empty error|Sources stay visible beside the answer.
TAB-NOTES-001|Notes|F-NOTE-01 F-MOB-07|FL-PRD-01|M06|notes|GET /notes*; PUT /notes/{id}*|conflict|List and note side by side.
IPAD-FILES-001|Files, landscape|F-DRV-01 F-MOB-07|FL-DRV-01|M05|files|GET /files; GET /files/{id}|loading empty selected|Sidebar, list and inspector; drag and drop between them.
IPAD-FILES-002|Files, portrait|F-DRV-01 F-MOB-07|FL-DRV-01|M05|files|GET /files|loading empty|Sidebar collapses to an overlay.
IPAD-FILES-003|Preview|F-DRV-10 F-MOB-07|FL-DRV-01|M05|files/{id}|GET /files/{id}/content|loading error|Close returns to the same place in the list.
IPAD-SHARE-001|Share|F-SHR-01 F-SHR-02 F-MOB-07|FL-SHR-01|M05|share/{id}|GET /shares*; POST /shares*; PATCH /shares/{id}*; DELETE /shares/{id}*|invalid success|A link can be turned off here.
IPAD-SYNC-001|Resolve a conflict|F-SYN-03 F-MOB-07|FL-SYN-03|M05|conflict/{id}|GET /conflicts/{id}*; POST /conflicts/{id}/resolve*|conflict|Nothing is preselected.
IPAD-SYNC-002|Version chosen|F-SYN-03 F-MOB-07|FL-SYN-03|M05|conflict/{id}|GET /conflicts/{id}*; POST /conflicts/{id}/resolve*|conflict|Apply is available only after a choice.
IPAD-SYNC-003|Conflict resolved|F-SYN-03 F-MOB-07|FL-SYN-03|M05|conflict/{id} (done)|GET /files|success|Names both files that now exist.
IPAD-PHOTOS-001|Photos|F-PHO-01 F-MOB-07|FL-PRD-01|M06|photos|GET /photos/timeline*|empty|Pointer hover and pinch both work.
IPAD-TALK-001|Talk, two panes|F-TLK-01 F-MOB-07|FL-TLK-01|M07|talk|GET /talk/rooms*; GET /talk/rooms/{id}/messages*|empty|Return sends, Shift+Return adds a line.
IPAD-NOTES-001|Notes with keyboard|F-NOTE-01 F-MOB-07|FL-PRD-01|M06|notes|GET /notes*; PUT /notes/{id}*|conflict|Holding Command lists the shortcuts.
IPAD-MULTI-001|Split View|F-AI-01 F-MOB-07|FL-AI-01|M08|multitasking|POST /ai/chat*|error|Compact width uses the phone layout.
IPAD-SETTINGS-001|Settings|F-SET-01 F-MOB-07|FL-AUTH-04|M05|settings|GET /auth/session; PUT /account/preferences|disabled|List and detail on one screen.
IPAD-PROFILE-001|Account and more|F-SET-02 F-CONN-04 F-AUTH-07 F-AUTH-03 F-DRV-08 F-DRV-11 F-ADM-01 F-MOB-07|FL-AUTH-03 FL-AUTH-04|M05|account|GET /auth/session; GET /accounts*; POST /auth/logout|expired|Every page of the phone app without a tablet design is reached from here and opens in the right pane.
IPAD-DASHBOARD-001|Home, landscape|F-HOME-01 F-MOB-07|FL-DRV-01|M05|home|GET /files; GET /activity*|loading empty|Problems come first.
IPAD-MODULES-001|All apps|F-HOME-01 F-MOB-07|FL-PRD-01|M06|apps|GET /modules*|empty|A module that is turned off is missing, not greyed out.
IPAD-MAIL-001|Mail, list and message|F-MAIL-01 F-MOB-07|FL-PRD-01|M06|mail|GET /mail/messages*; POST /mail/send*|empty error|The list stays while reading.
IPAD-CAL-001|Calendar, week and day|F-CAL-01 F-MOB-07|FL-PRD-01|M06|calendar|GET /calendars*; GET /events*|empty|The day list has the same content as the week.
IPAD-CONTACTS-001|Contacts|F-CON-01 F-MOB-07|FL-PRD-01|M06|contacts|GET /contacts*; PUT /contacts/{id}*|empty|List and card stay in step.
IPAD-TASKS-001|Tasks|F-TASK-01 F-MOB-07|FL-PRD-01|M06|tasks|GET /tasks*; PUT /tasks/{id}*|empty|Completing a task can be undone.
IPAD-BOARDS-001|Board|F-BRD-01 F-MOB-07|FL-PRD-01|M06|boards/{id}|GET /boards/{id}*; PATCH /cards/{id}*|empty|Cards also move with a menu.
IPAD-OFFICE-001|Document|F-OFC-01 F-MOB-07|FL-PRD-01|M06|office/{id}|POST /office/session*|disconnected|Shows who is editing and whether it is saved.
IPAD-MEDIA-001|Player and list|F-MED-01 F-MOB-07|FL-PRD-01|M06|media/{id}|GET /files/{id}/content|error|All controls are labelled.
IPAD-FLOW-001|Automations|F-FLW-01 F-MOB-07|FL-FLW-01|M09|automations|GET /automations*; PUT /automations/{id}*|empty error|List and last runs on one screen.
IPAD-BIZ-001|Business assistant|F-AI-09 F-MOB-07|FL-AI-01 FL-WRK-01|M08|workspace/assistant|POST /ai/chat*; GET /ai/sources*|empty error|Sources stay visible beside the answer.
"""
SCREENS = [dict(zip("id name features flows milestone route api states acceptance".split(), [c.strip() for c in l.split("|")])) for l in _S.strip().splitlines()]
PLATFORM = {"WEB": "web", "ADMIN": "web", "WIN": "windows", "LNX": "linux", "AND": "android", "IOS": "ios", "TAB": "android-tablet", "IPAD": "ipad"}
MODULES = [m for m in dict.fromkeys(f["module"] for f in FEATURES)]
F = {f["id"]: f for f in FEATURES}; FL = {f["id"]: f for f in FLOWS}; SC = {s["id"]: s for s in SCREENS}
for s in SCREENS:
    s["platform"] = PLATFORM[s["id"].split("-")[0]]; s["module"] = F[s["features"].split()[0]]["module"]
    s["role"] = "Owner" if s["id"].startswith("ADMIN-SETUP") else "Admin" if s["id"].startswith("ADMIN") or s["id"].endswith("-ADMIN-001") or s["id"] in ("WEB-AI-004", "WEB-APPS-001", "WEB-APPS-002") else F[s["features"].split()[0]]["role"]

RETIRED = {"WEB-ONBOARD-001": "The server shows its own sign-in page, so there is nothing to choose first.", "WEB-CONNECT-001": "The web app belongs to one server. Apps ask for the address themselves.",
           "WEB-CONNECT-002": "As above; apps show the check during setup.", "WEB-AUTH-002": "Approval on another server is gone. WEB-LINK-001 approves apps on this server."}

ORDER = lambda m: int(m[1:])

def check():
    e = []; st = {k for k, _, _ in STATES}
    for coll, n in ((FEATURES, "feature"), (FLOWS, "flow"), (SCREENS, "screen")):
        ids = [x["id"] for x in coll]
        if len(ids) != len(set(ids)): e.append(f"duplicate {n} id")
    for f in FEATURES:
        if len(f) != 11: e.append(f"{f['id']} fields")
        e += [f"{f['id']} depends on unknown {d}" for d in f["depends"].split() if d not in F]
        if not any(f["id"] in s["features"].split() for s in SCREENS) and f["role"] != "System": e.append(f"{f['id']} has no screen")
        if not any(f["id"] in x["features"].split() for x in FLOWS): e.append(f"{f['id']} has no flow")
    for x in FLOWS:
        if len(x) != 10: e.append(f"{x['id']} fields")
        e += [f"{x['id']} unknown {i}" for i in x["features"].split() if i not in F]
        if not any(x["id"] in s["flows"].split() for s in SCREENS): e.append(f"{x['id']} has no screen")
    for s in SCREENS:
        e += [f"{s['id']} unknown {i}" for i in s["features"].split() if i not in F] + [f"{s['id']} unknown {i}" for i in s["flows"].split() if i not in FL] + [f"{s['id']} unknown state {i}" for i in s["states"].split() if i not in st]
    # platform parity: a feature promised on a platform must have a screen there
    pm = {"web": "web", "win": "windows", "lnx": "linux", "and": "android", "ios": "ios"}
    for f in FEATURES:
        for p in f["platforms"].split():
            have = {s["platform"] for s in SCREENS if f["id"] in s["features"].split()}
            ok = (have & {"android-tablet", "ipad"} or have & {"android", "ios"}) if p == "tab" else pm[p] in have
            if not ok and f["role"] != "System": e.append(f"GAP {f['id']} {f['name']}: no {p} screen")
    return e

if __name__ == "__main__":
    from collections import Counter
    print(len(FEATURES), "features", len(FLOWS), "flows", len(SCREENS), "screens", Counter(s["platform"] for s in SCREENS)); print("\n".join(check()) or "registry consistent")
