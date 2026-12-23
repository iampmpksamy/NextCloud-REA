"""Inputs, outputs, rules and errors of every feature. id | inputs | outputs | business rules | errors   (; separates items)"""
SPEC = {l.split("|")[0].strip(): [[y.strip() for y in x.split(";")] for x in l.split("|")[1:]] for l in """
F-CONN-01|Typed address|One HTTPS origin|HTTPS is added when missing; path, query and user info are removed|Not an address; host not found
F-CONN-02|Origin; LAN permission|Allowed or refused|Every resolved address is checked, also after redirects; LAN needs administrator policy and the person's choice|SSRF_BLOCKED; cross-origin redirect; TLS failure
F-CONN-03|Verified origin|Product, version, maintenance state, modules|Results come from the live server, never from a guess|Maintenance; not a supported server; timeout
F-CONN-04|Account choice|Active account|Caches, search and drafts are kept apart per account|Target account expired
F-CONN-05|None|Recent checks without secrets|A person sees only their own events|Database unavailable
F-AUTH-01|Verified origin|Login page address; then a session|A request ends after 15 minutes; polling stops on cancel|Expired; denied; upstream unreachable
F-AUTH-02|Username, app password|Session|The secret is encrypted before it is stored; ordinary account passwords are to be refused from M02|Wrong credentials; rate limited
F-AUTH-03|Session|Session list; ended session|Sessions last 12 hours; the upstream password is revoked at sign-out and the stored secret erased|Upstream unreachable: revocation is queued
F-AUTH-04|Device sign-in or device id|Device record; revoked device|Each device has its own upstream app password, so it can be revoked alone|Upstream unreachable: revocation is queued and shown as pending
F-AUTH-05|Second factor on the server's page|Session|We never see the second factor|Denied on the server's page
F-AUTH-06|Link choice|Upstream recovery page|We never handle the password|Server has no recovery page
F-AUTH-07|Workspace choice|Files, people and rules of that space|A business space can forbid external models and public links|Membership ended
F-AUTH-08|Role change|New rights at once|The upstream server stays the limit; the last administrator cannot be removed|Not allowed; last administrator
F-AUTH-09|Biometric or device PIN|Unlocked app|The device PIN is always an alternative; locked again after the chosen time|Too many attempts: device PIN
F-DRV-01|Folder path|Items with size, change time and rights|Read from upstream on each visit; cached copies show their time|Not found; no permission; upstream down
F-DRV-02|View choice|List or grid|The choice is remembered per person|None beyond browsing
F-DRV-03|Files, target folder|Uploaded files|Resumes from the last confirmed chunk; checksum compared; a same name asks first|No space; connection lost; name not allowed
F-DRV-04|Selected items|Files or one archive; result per item|Partial success is shown per item|One item fails: others continue
F-DRV-05|Item, new name or folder|Changed item|If-Match on every change; nothing is overwritten without asking|Name taken; changed meanwhile; no permission
F-DRV-06|Item, star or tag|Marked item|Favourites are personal; tags can be shared|Tag not allowed
F-DRV-07|Words, filters|Items the person can open|Results never reveal names the person cannot open|Search app missing: folder search only
F-DRV-08|Item in Trash|Restored or deleted item|Kept 30 days unless the server says otherwise; permanent deletion needs a typed word|Original folder gone: ask for another
F-DRV-09|Version|Restored version|The current version is kept as a version|Version expired
F-DRV-10|File|Preview and details|Previews run without scripts|No preview for this type
F-DRV-11|None|Used and total space|A warning appears at 90%|Quota unknown
F-SHR-01|Item, person or group, right|Share|Rights cannot exceed the sharer's own; removal takes effect at once|Person unknown; sharing disabled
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
F-MOB-06|Event|Notification|No file names in the push message; the app fetches the text|Permission refused
F-MOB-07|Window size|One, two or three panes|Folder, selection and scroll survive rotation|None beyond the screens shown
F-NTF-01|Events|List, read state|Types can be switched off one by one|Upstream unavailable
F-ACT-01|Filters|Events by day|Shows only items the person can open|Activity app missing
F-HOME-01|None|What needs attention, recent files, storage|Problems come first|A part fails: the rest still shows
F-SET-01|Theme, density, language|Saved preferences|Follows the system until changed|Not saved: old value stays
F-SET-02|None|Name, server, storage|Name and picture are changed upstream|Session expired
F-RDM-01|None|Released and planned parts|Only finished work is called available|None
F-OFC-01|Document|Edited document|Editing needs an Office server; each save makes a version|Office not installed; connection lost: read-only
F-CAL-01|Event|Saved event, invitations|Times show the person's zone; invitations are sent only on confirmation|Changed meanwhile
F-CON-01|Contact|Saved contact|Unknown fields from other clients are kept|Changed meanwhile
F-MAIL-01|Message|Sent or filed message|Remote images are blocked; sending can be undone for 10 seconds|Not sent: kept as draft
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
F-APP-02|Permission list, groups|Granted rights|New permissions in an update need consent again|Refused: not enabled
F-FLW-01|Automation|Runs with results|Pauses after 3 failures in a row|Target missing; permission ended
F-FLW-02|Trigger, condition, action|Saved automation|A test run changes nothing|Step incomplete
F-ADM-01|None|State of each service|Problems first, with the action|Agent unreachable
F-ADM-02|Person, group, limit|Saved account|Removing a person asks who receives the files|Name taken; last administrator
F-ADM-03|Address, access|Mounted storage|Read, write and rename are tested before saving|Offline; no permission
F-ADM-04|Backup or restore choice|Backup; restored copy|A restore is checked in a copy before it can replace the live server; an incomplete backup is never called good|Target full; check failed
F-ADM-05|Version|Updated server|Needs a complete backup from today; returns by itself if the check fails|Update failed: old version back
F-ADM-06|Filters|Events|Cannot be edited; holds no secrets or file content|None beyond access rights
F-ADM-07|Setup code, answers|Working server|The code works once; setup closes for good afterwards|Code wrong; domain not reachable
""".strip().splitlines()}
