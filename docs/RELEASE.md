# 6DAiNAS Cloud 0.2.0, test version

23 December 2026. The first version that is a server of its own. **For test files only.**

## What works

- **Files:** folders, uploads that continue after a broken connection, rename, move, trash. Every file is compared with its checksum.
- **People and workspaces:** administrators and members, workspaces with owners, managers and members, storage limits, audit log.
- **Safe accounts:** second factor, passkeys, confirmation before risky actions, forgotten password by mail, rescue command.
- **Everyday:** setup steps, several accounts in one browser, connection check, light and dark, use on phones in the browser.

Installation: [INSTALL.md](INSTALL.md). All changes: [CHANGELOG.md](../CHANGELOG.md).

## What does not work yet

| Missing | Planned for |
|---|---|
| Backup and restore. Until then, at most 5 GB | M03 |
| Sharing with links, older versions and search in the pages, previews | M03 |
| Apps for Windows and Linux, WebDAV | M04 |
| Apps for Android and iOS | M05 |
| Calendar, contacts, mail, documents, Talk | M06, M07 |
| Assistant | M08 |
| Signed packages and updates from the page | M10, M12 |

## Tested, and not

On Linux with Node 22, PostgreSQL 17 and Chromium: automated tests of server, database and pages, every route with the IDs of somebody else, containers killed while saving, every instruction for bad days, 20 protections switched off one by one, and an installation from nothing with and without HTTPS. Five independent reviews. Details: [evidence](evidence/0.2.0.md), [progress](MILESTONE-02-PROGRESS.md).

**Not tested:** a real phone as authenticator or passkey, a real mail provider, Firefox and Safari, screen readers with people who use them, ARM processors, more than a few people at the same time.

## Not decided

- The licence of the product ([ADR-009](adr/ADR-009-license-strategy.md))
- Whether and when this is pushed to GitHub. Nothing has been pushed or published.
