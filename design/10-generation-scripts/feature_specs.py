"""Inputs, outputs, rules and errors of every feature. id | inputs | outputs | business rules | errors   (; separates items)"""
SPEC = {l.split("|")[0].strip(): [[y.strip() for y in x.split(";")] for x in l.split("|")[1:]] for l in """
F-CONN-01|Typed address or QR code|One HTTPS server|HTTPS is added when missing; the address is remembered per account|Not an address; no answer; not a 6DAiNAS server
F-CONN-02|Address the server should call|Allowed or refused|Every resolved address is checked, also after redirects; internal addresses need an administrator|Refused address; redirect to an internal address
F-CONN-03|Server address|Version, modules, certificate state|Certificate checks cannot be switched off; an app says when it or the server is too old|Certificate error; version too old; timeout
F-CONN-04|Account choice|Active account|Caches, search and drafts are kept apart per account|Target account expired
F-CONN-05|None|Speed and state of connection, sign-in, storage|Measures only between this browser and the server|A part does not answer
F-AUTH-01|Username, password|Session|Slow hash; same answer for unknown names; 10 tries in 5 minutes per address|Wrong entry; too many tries; account disabled
F-AUTH-02|System, device name; approval|Token for that device|The code works for 10 minutes and once; approving needs a signed-in browser, not another app|Code expired; refused
F-AUTH-03|Session|Session list; ended session|A browser session ends after 7 days without use; signing out deletes it on the server|Session already ended
F-AUTH-04|Device id|Revoked device|A device ends after 90 days without use; revoking works at once on the server|Device not found
F-AUTH-05|Authenticator code or recovery code; or a passkey alone|Session; ten recovery codes|A passkey replaces password and second factor; codes work once; turning it off needs the password; an administrator can turn it off for somebody, with a new sign-in, an audit entry and a notice to that person|Wrong code; clock differs too much
F-AUTH-06|Username or mail address; or a command on the server machine|One-time link; new password|Same answer whether the account exists or not; the link works once for 30 minutes; a new password ends all sessions and removes all passkeys and app passwords; the command also removes the second factor and writes an audit entry|Mail is not set up: ask an administrator; link expired
F-AUTH-07|Workspace choice|Files, people and rules of that space|A business space can forbid external models and public links|Membership ended
F-AUTH-08|Role change|New rights at once|Server roles are administrator and member; workspace roles are owner, manager, member and guest; the last administrator stays|Not allowed; last administrator
F-AUTH-09|Biometric or device PIN|Unlocked app|The device PIN is always an alternative; locked again after the chosen time|Too many attempts: device PIN
F-DRV-01|Folder|Items with size, change time and rights|A person sees only own and shared items; cached copies show their time|Not found; server not reachable
F-DRV-02|View choice|List or grid|The choice is remembered per person|None beyond browsing
F-DRV-03|Files, target folder, checksum|Uploaded files|Continues from the received bytes; the checksum is required; finishing twice gives the same answer; a same name asks first|No space; connection lost; damaged on the way; name not allowed
F-DRV-04|Selected items|Files or one archive; result per item|Partial success is shown per item|One item fails: others continue
F-DRV-05|Item, new name or folder|Changed item|Every change names the version it is based on; nothing is overwritten without asking|Name taken; changed meanwhile; no permission
F-DRV-06|Item, star or tag|Marked item|Favourites are personal; tags can be shared|Tag not allowed
F-DRV-07|Words, filters|Items the person can open|Results never reveal names the person cannot open|Index not ready: names only
F-DRV-08|Item in Trash|Restored or deleted item|Kept 30 days unless the server says otherwise; permanent deletion needs a typed word|Original folder gone: ask for another
F-DRV-09|Version|Restored version|The current version is kept as a version|Version expired
F-DRV-10|File|Preview and details|Previews run without scripts|No preview for this type
F-DRV-12|File, reason for breaking|Lock with holder and end time|One lock per file, for writing only; reading is always possible; ends after 30 minutes without renewal; the holder, a workspace manager or the owner can end it, which is logged; WebDAV and Office use the same lock|Held by somebody else: 423; lock lost: the save becomes a conflict copy
F-DRV-11|None|Used and total space|A warning appears at 90%|Quota unknown
F-SHR-01|Item, person or workspace, right|Share|Rights cannot exceed the sharer's own; removal takes effect at once|Person unknown; sharing disabled
F-SHR-02|Item, expiry, password|Link|Server policy decides which fields are required; turning off ends the link at once|Policy not met
F-SHR-03|Link, password|Shared item|The password is sent in a request body and unlocks for a short time; attempts are limited|Expired; wrong password; removed
F-SYN-01|Folder pair|Equal content on both sides|Changes are written to the journal first; deletions go to Trash|Locked file; no space; network lost
F-SYN-02|Ticked folders|Local copy of those folders|Unticking removes only the local copy|Not enough disk
F-SYN-03|Two versions, decision|One agreed version or both|Nothing is chosen in advance; the other version stays in history; the device name is shown|Changed again: compare again
F-SYN-04|Queued changes|Applied changes|Order is kept per file; waits grow after failures|Refused by the server: shown to the person
F-SYN-05|Sign-in to the computer|Running sync, tray icon|Can be paused or quit; never needs administrator rights|No tray on this desktop: notification instead
F-SYN-06|Right click on a synced item|Share, link, versions|Only inside the synced folder|Extension not installed
F-SYN-07|Opening an online-only file|Downloaded file|Windows first; not offered on Linux until proven|Offline: cannot open
F-SYN-08|Package|Installed, updated or removed app|Signature checked first; removal keeps synced files unless ticked|Signature wrong; update fails: old version stays
F-MOB-01|File marked offline|Local copy|Encrypted by the device; removed at sign-out after a warning|No space
F-MOB-02|Albums, folder, network rule|Uploaded photos|Never deletes from the server or the device; originals, not reduced copies|Paused by system; no space; access refused
F-MOB-03|Item from another app|Saved file|Account and folder are shown before saving|Signed out
F-MOB-04|Request from the system Files app|Files and folders|Respects the app lock|Signed out; offline
F-MOB-05|Transfers|Progress and reason for waiting|The system decides when background work runs|Stopped by the system: resumes later
F-MOB-06|Event|Notification|No content in the push message, the app fetches the text; each permission is asked when first needed: notifications after the first share or conflict, microphone at the first call, camera when it is turned on; without a push service it asks the server when opened and when the system allows|Permission refused; no push service
F-MOB-07|Window size|One, two or three panes|Folder, selection and scroll survive rotation|None beyond the screens shown
F-NTF-01|Events|List, read state|Types can be switched off one by one|Not available for the moment
F-ACT-01|Filters|Events by day|Shows only items the person can open|No events yet
F-HOME-01|None|What needs attention, recent files, storage|Problems come first|A part fails: the rest still shows
F-SET-01|Theme, density, language|Saved preferences|Follows the system until changed|Not saved: old value stays
F-SET-02|None|Name, server, storage|Name and picture are changed here|Session expired
F-RDM-01|None|Released and planned parts|Only finished work is called available|None
F-OFC-01|Document|Edited document|Editing needs an Office server; each save makes a version|Office not installed; connection lost: read-only
F-CAL-01|Event|Saved event, invitations|Times show the person's zone; invitations are sent only on confirmation|Changed meanwhile
F-CON-01|Contact|Saved contact|Unknown fields from other clients are kept|Changed meanwhile
F-MAIL-01|Message|Sent or filed message|Uses the mailbox the person already has; remote images are blocked; sending can be undone for 10 seconds|Mailbox refuses; not sent: kept as draft
F-NOTE-01|Text|Saved note|Plain Markdown files; saves while typing|Changed meanwhile: both kept
F-TASK-01|Task, date, person|Saved task|Same data as other CalDAV clients|Changed meanwhile
F-BRD-01|Card, list|Moved card|Cards can be moved without dragging|Board changed: reload
F-PHO-01|Scroll, filter|Photos by day|Places only if photos contain them|No preview yet
F-MED-01|Audio or video|Playback|Streams with seeking; captions when a file exists|Format not supported: download
F-TLK-01|Message, attachment|Delivered message|Order comes from the server; unsent messages stay with a retry|Not a member; offline
F-TLK-02|Call|Audio and video|Camera and microphone start only after consent|No microphone; connection lost: rejoin
F-TLK-03|Window or screen|Shared picture|A visible sign shows that sharing is on|Permission refused
F-TLK-04|Title, time, people|Meeting and invitations|Guests wait until admitted|Calendar missing: link only
F-AI-01|Question, chosen sources|Answer with citations|Only files the person can open now; no source, no claim|Nothing found; model down
F-AI-02|Proposed changes, decision|Applied changes, audit entry|Exact paths shown; valid for 15 minutes and once; files changed since are skipped; undo for 30 days if unchanged|Partly done: list per item
F-AI-03|Source, permission|Indexed or removed source|External use is a second, separate permission per source; removal deletes the index|Cannot read source
F-AI-04|Provider, limits|Working model, usage|External providers are off by default; no switch from local to external without a decision|Key wrong; limit reached
F-AI-05|Preference|Remembered item|Visible, editable, can be switched off|Memory off
F-AI-06|Document|Fields with certainty|Uncertain fields must be checked before export|Unreadable scan
F-AI-07|Recording everyone agreed to|Summary with times|No recording until each person agrees; the organiser can delete it|Someone refuses: no recording
F-AI-08|Tool server, allowed tools|Usable tools|Each tool is allowed separately; writes still need approval|Tool changed: allowed again first
F-APP-01|App|Enabled or disabled app|Only compatible, signed versions|Incompatible; signature wrong
F-APP-02|Permission list, people|Granted rights|New permissions in an update need consent again|Refused: not enabled
F-FLW-01|Automation|Runs with results|Pauses after 3 failures in a row|Target missing; permission ended
F-FLW-02|Trigger, condition, action|Saved automation|A test run changes nothing|Step incomplete
F-ADM-01|None|State of each service|Problems first, with the action|Worker unreachable
F-ADM-02|Person, role, limit|Saved account|Disabling keeps the files and ends every session; removing asks who receives the files|Name taken; last administrator
F-ADM-03|Address, access|Mounted storage|Read, write and rename are tested before saving|Offline; no permission
F-ADM-04|Target, schedule, recovery key, or a backup to restore|Backup with check; restored copy or server|Files, database and server key are one encrypted unit; people can work during a backup, because nothing is deleted from the data folder meanwhile; the recovery key must be saved first; a new key works for new backups only, so old backups keep needing the old key and show its number; an incomplete backup is never called good; after a restore all sessions, app passwords and links end and clients compare everything without deleting local files|Target full; check failed; recovery key wrong
F-ADM-05|Version|Updated server|Always makes its own complete backup; only the last short step stops writing; returns by itself if the check fails; a manual rollback is a restore with all its rules and lists later changes that would be lost|Backup incomplete: blocked; update failed: old version back
F-ADM-06|Filters|Events|Cannot be edited; holds no secrets or file content|None beyond access rights
F-ADM-07|Setup code, first administrator, answers|Working server|The code changes at every start and stops working once an administrator exists; later steps need that administrator|Code wrong; domain not reachable
F-SYN-09|App name, what it may use|Password for that app, shown once|Never opens the website; can be read-only; removed on its own|Client uses an old protocol
F-AI-09|Question in a workspace|Answer with citations; report|Uses only sources the workspace shares and the asking person can open; never says that others exist; owners choose sources|No source; person is a guest
F-ADM-08|Folder on the server, person, trial or real|Imported files, list of problems|Source is read only; a file is skipped only if the same content is already in the same place; every file is compared|Unreadable file; names differ only in capitals
""".strip().splitlines()}
