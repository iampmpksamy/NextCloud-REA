# Security architecture

## Controls

"Built" means in the code of `milestone/02-identity-security`. "Prototype" means tested on `milestone/03-own-server`, not approved.

| Control | State | Detail |
|---|---|---|
| Session token | Built | Random; only its hash is stored; cookie that scripts cannot read; ends after 7 days without use |
| CSRF token, origin check, rate limits, CSP and other headers | Built | Limits are kept in memory of one process |
| Devices | Built, new flow as prototype | Own token each, 90 days without use, revoked at once |
| Passwords | Prototype | scrypt (N 32768, r 8, p 3), at least 10 characters, same answer for unknown names |
| Sign-in limit | Prototype | 10 tries in 5 minutes, plus 20 per username |
| First administrator | Prototype | Setup needs a code from the server log and works once |
| Roles | Prototype | Administrator and member; the last administrator cannot be removed |
| Isolation | Prototype | Another person's file answers like a missing one |
| Downloads | Prototype | Always as a download, never run as a page |
| Audit log | Prototype | Sign-in, people, devices, deletion |
| Address guard (SSRF) | Built for the old connection | Code is restored in M02, then used for backup targets (M03), mail servers and remote images (M06), AI providers (M08), webhooks and link previews (M09) |
| Second factor, passkeys, workspace rules | M02 | Designed |
| Share rules, backup encryption | M03 | Designed |

## Threats

| Threat | Answer |
|---|---|
| Another person's data | Filter in the data layer, two-account tests on every route |
| Stolen password | Second factor; list of devices; changing the password ends other sessions |
| Stolen device | Revoke it. The system keystore and app lock protect it meanwhile. Files already on it stay on it |
| Tricked into approving a foreign code | The page names the device and its rights; the code lasts 10 minutes |
| Someone else sets up the server first | Setup code from the machine itself |
| Database copied | Passwords, tokens and links only as hashes. Secrets that must be readable (authenticator, mailbox, AI keys) are encrypted with the server key, which is not in the database |
| Backup stolen | Encrypted; useless without the recovery key |
| Old backup restored | All sessions, devices, app passwords and links end. If the old server still runs, everything withdrawn or changed since is carried over: disabled and removed people, roles, memberships, shares, passwords, passkeys. On a new machine this cannot be known, so nobody can sign in at first. Only the browser that entered the setup code and the recovery key can review people and shares and open the server (ADMIN-RESTORE-002). A former administrator therefore cannot get in first. Until the server is opened it stays in the state "restored, not opened": each start writes a new setup code, and with the recovery key another browser can take over the review. A manual rollback follows the same rules |
| Intruder added a passkey | A new password, by mail, by an administrator or by the command, removes all passkeys and app passwords |
| Administrator takes over an account | Possible by setting a new password. Only one route can do it; it needs a recent sign-in, writes an audit entry and tells the person. The prototype also allows it in the general edit route; that must go |
| Stolen session changes the mail address | Needs the password; counts only after the new address confirmed; the old one is told |
| Risky administrator action | Password again if the last sign-in is older than 10 minutes: roles, recovery, mail, backup, restore, updates |
| Only administrator locked out | A command on the server machine resets the password, removes second factor and passkeys, ends sessions and writes an audit entry. Whoever controls the machine controls the server anyway |
| Password mail abused | Same answer for unknown names, one use, 30 minutes, rate limit; the second factor stays on |
| Disk stolen | Files are **not** encrypted by us. Use disk encryption of the NAS. The setup guide must say so |
| Administrator reads files | Possible for whoever controls the machine. Stated openly; end-to-end encryption is not planned for 1.0 |
| Harmful file in preview | Separate origin, no scripts, size limits |
| Leaked public link | End date and password by workspace rule; revoke at once |
| Path tricks in sync | Checks in `sync-contracts`; writes stay in the chosen folder |
| Lost or changed data | Checksums, versions, trash, backup with a tested restore |
| Harmful extension or update | Signed manifest, limited token; signature check |

## AI

| Topic | Rule |
|---|---|
| Providers | One gateway. Ollama is the default; OpenAI, Anthropic and Gemini are off until an administrator adds them |
| Model choice | Administrator allows models; the answer names the model used |
| Local and external | Content leaves the server only if the administrator enabled the provider and the person gave that source a second, separate permission |
| Data access | Only chosen sources, and only files the person can open at that moment |
| Business assistant | Sources are chosen by the workspace owner. Each member gets only what their own rights allow. The answer never says that other files exist, not even how many. Guests cannot use it |
| Retrieval | Passages carry owner, file and version; changed or forbidden passages are dropped |
| Citations | A claim without a passage is removed; a citation opens the exact place |
| Prompt injection | File text is marked as data and cannot call tools. Tools come from a fixed list with checked parameters |
| Approval | Every write shows the exact changes. Approval is tied to that list and expires after 15 minutes. Files changed since are skipped. Undo works for 30 days if the file is unchanged |
| Never automatic | Deleting, sharing, sending |
| Cost | Tokens and cost per account, limits by administrator |
| Memory and history | Visible, deletable, off switch; conversations are kept 90 days |
| Call recordings | Start only when every participant agreed |
| Audit | Question time, model, sources, proposal, decision; not the text of the answer |
| Failure | Says what failed; never switches from local to external by itself |

Injection cannot be fully prevented. The design limits what a successful injection can do: it can produce a wrong answer or a bad proposal, but cannot act.

## Secrets

In environment files or Docker secrets, never in the repository. Today only the database password is required.

- **Server key** (M02): made at the first start, kept in the data folder with narrow rights, never in the database. It encrypts secrets that must be readable.
- **Recovery key** (M03): encrypts every backup, which contains the server key. The owner must save it before backups start; it is not stored where the backup is. A new key works for new backups only. Each backup shows the number of its key, and the old key must be kept as long as its backups.
