# Security

## Supported versions

| Version | State |
|---|---|
| 0.4.0 | Test version. Keep a copy of your files somewhere else |
| 0.3.0, 0.2.0 | Ended. Update to 0.4.0 |
| 0.1.0 | Ended. It connected to another server |

## Report a problem

**Do not open a public issue.** Use private vulnerability reporting on GitHub, or contact the owner privately. Do not include real passwords, tokens or files.

## What protects the server

- **Passwords** are stored as scrypt hashes. A password that an administrator has set opens no session before the person has chosen an own one.
- **Second factor and passkeys** are optional for each person. Risky actions need a sign-in or confirmation of the last 10 minutes.
- **Sessions** live in a cookie that no script can read, devices use their own token. The database holds hashes only.
- **Writes** need our own origin and the token of the session. Attempts are limited per address, name and session.
- **Access to files** comes only from membership in a space or from a share, and is checked again inside each change.
- **Public links** hold 192 random bits, show one item for reading, and can have an end date and a password. The database holds only hashes.
- **Secrets** that the server must read again are encrypted with the file `server-key` in the data folder.
- **Outgoing calls** never reach private addresses, except hosts named in `ALLOWED_PRIVATE_HOSTS`. Encryption cannot be turned off.
- **Files** are compared with their SHA-256 when they arrive. They are given out as downloads, never as pages. Only PDF files open inside a page, with a fixed type and only in our own pages.

## Known limits

- The server stores at most 5 GB while no daily backup works.
- Backups are encrypted. Files and the database on the disk of the server are not. Encrypt the disk if somebody could take it.
- Whoever controls the server machine controls the server.
- The audit log holds network addresses for one year.
- Rate limits count in memory: they start again after a restart, and only one API process may run.
