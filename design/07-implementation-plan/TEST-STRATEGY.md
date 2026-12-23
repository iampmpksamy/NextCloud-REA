# Test strategy

Tests never run against the owner's production server. They use the staging containers and invented data.

| Level | What | Tool | When |
|---|---|---|---|
| Unit | Schemas, path rules, conflict names, contrast | Vitest, cargo test | Every change |
| Security | SSRF, cookies, account isolation, redaction, limits | Vitest | Every change |
| Integration | API with PostgreSQL and Nextcloud | Vitest, Docker | Every change |
| End to end | Each Flow ID, with its failure path | Playwright | Every change to web |
| Fault | Killed process, full disk, dropped network, clock change | Scripts | M03, M04 |
| Device | Background limits, low storage, permission refusal | Real devices | M05 |
| Accessibility | Automatic rules, keyboard, screen readers, 200% text | axe, manual | Every screen; full pass in M12 |
| AI | Injection texts, withdrawn access, refusal without sources | Fixed test set | M08 |
| Restore | Backup onto an empty machine | Script and checklist | M10 |
| Load | Folder sizes, parallel uploads | k6 or similar | M12 |

## Tests that decide a milestone

| Milestone | Deciding test |
|---|---|
| M02 | Account A gets 403 or 404 on every route with account B's identifiers |
| M03 | Interrupt an upload at each chunk; the final checksum matches |
| M04 | Two clients edit the same file offline; both edits exist afterwards |
| M05 | Camera backup completes after a restart on real devices |
| M07 | Two accounts call each other from different networks |
| M08 | A withdrawn file disappears from answers immediately |
| M10 | A server restored from backup matches the original |

## Evidence

A result counts only with the command, commit, date and output. States are PASS, FAIL, BLOCKED and NOT TESTED.

## Known limits

- macOS, iOS and store signing need hardware and accounts that are not available (BLOCKED).
- Installed test packages on this machine contain Windows binaries, so Vitest does not start there. A clean `npm ci` on Linux works.
