# ADR-024: Names that fit every system

**Status:** Proposed, 2026-12-27. Built on the branch `milestone/04-sync`; the owner decides with the release of 0.4.0.

## Context
Linux allows nearly every name. Windows does not tell `A.txt` from `a.txt`, drops dots and spaces at the end of a name, refuses `: * ? " < > |`, and keeps names such as `CON` for itself. If the server holds two files that Windows takes for one, a synced folder or an unpacked ZIP file would lose one of them.

## Decision
- **Two names that Windows takes for one cannot lie side by side on the server.** For the comparison, letters are made small, and dots and spaces at the end do not count. The name itself stays as it was typed.
- **Names that Windows cannot write stay allowed.** People on Linux and in the browser may use them. The app for Windows writes such a file under another name (`a:b.txt` as `a_b.txt`) and remembers the real one. It never renames the file on the server because of that.
- The server (TypeScript) and the sync program (Rust) follow the same rules. Both run the examples in `crates/sync-contracts/name-cases.json`.
- Existing names: where two become one, the younger gets a number, as with "Keep both". Migration 13 does that once.

## Rejected alternatives
- Refuse all names that Windows cannot write: people without Windows would be told that their own files have wrong names.
- Leave it to the app: with `report.txt` and `report.txt.` on the server, it could only show one of them.

## Consequences
On Linux, a second file that differs only in capital letters or in a dot at the end cannot be uploaded. It stays on the device, and the sync program says so.
