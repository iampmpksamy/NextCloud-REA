# ADR-017: 6DAiNAS Cloud is its own server

**Status:** Accepted with M01-R2, 2026-12-23. Applies from M02.

## Context
M01 and the first part of M02 read files from a Nextcloud server. The owner wants an independent product: own accounts, own storage, no connection to Nextcloud, several devices per person.

## Decision
One server holds accounts, files and rules. Clients talk only to it. The Nextcloud provider and its sign-in are removed from the product and stay in Git history.

This supersedes ADR-003, ADR-004, ADR-005, ADR-010 and ADR-014.

## Rejected alternatives
- Keep both, own storage and a Nextcloud connection: two owners of the same files and twice the tests.
- Wait until M11 as ADR-010 says: every client would first be built against an interface we then throw away.

## Consequences
We alone answer for people's data. So backup and a passed restore drill move to M03, before any real file is stored. The restore must work on an empty machine with only the backup and its recovery key. A forgotten administrator password is solved by a command on the server machine, because nobody else can help. Other apps connect through open standards (ADR-020).
