# Test strategy

Tests never run against the owner's production server. They use throwaway containers of our own server and invented data.

| Level | What | Tool | When |
|---|---|---|---|
| Unit | Schemas, path rules, conflict names, contrast | Vitest, cargo test | Every change |
| Security | Address guard, cookies, account isolation, redaction, limits | Vitest | Every change |
| Integration | API with PostgreSQL and a real data folder | Vitest, Docker | Every change |
| End to end | Each Flow ID, with its failure path | Playwright | Every change to web |
| Fault | Killed process, full disk, dropped network, clock change | Scripts | M03, M04 |
| Device | Background limits, low storage, permission refusal | Real devices | M05 |
| Accessibility | Automatic rules, keyboard, screen readers, 200% text | axe, manual | Every screen; full pass in M12 |
| AI | Injection texts, withdrawn access, refusal without sources | Fixed test set | M08 |
| Durability | Kill at each step of a write; commit fails after rename; reply lost; damaged file; full disk | Scripts | M02 for what exists, all in M03 |
| Restore | Backup made during heavy use, onto an empty machine, with time measured | Script and checklist | M03, then every release |
| Standards | WebDAV, CalDAV, CardDAV with other apps | litmus and real apps | M04, M06 |
| Load | Folder sizes, parallel uploads | k6 or similar | M12 |

## Tests that decide a milestone

| Milestone | Deciding test |
|---|---|
| M02 | Account A gets 403 or 404 on every route with account B's identifiers. The only administrator, locked out, gets back in by the reset command |
| M03 | Interrupt an upload at each chunk; the final checksum matches. Restore onto an empty machine with only backup and recovery key; every checksum matches; a client that was ahead of the backup loses nothing; a device revoked after the backup stays out |
| M04 | Two clients edit the same file offline; both edits exist afterwards |
| M05 | Camera backup completes after a restart on real devices |
| M07 | Two accounts call each other from different networks |
| M08 | A withdrawn file disappears from answers immediately |
| M10 | A failed update returns to the previous version, data intact |

## Evidence

A result counts only with the command, commit, date and output. States are PASS, FAIL, BLOCKED and NOT TESTED.

## Known limits

- macOS, iOS and store signing need hardware and accounts that are not available (BLOCKED).
- Installed test packages on this machine contain Windows binaries, so Vitest does not start there. A clean `npm ci` on Linux works.
