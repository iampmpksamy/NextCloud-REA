# Security architecture

## In the code today

| Control | Detail |
|---|---|
| SSRF guard | Address checks, private ranges refused unless an administrator allows them, cross-origin redirects blocked on signed-in requests |
| TLS | Certificate checks cannot be turned off for HTTPS. Plain HTTP to a home network is possible, and the staging Compose file allows it by default |
| Secrets | Upstream password encrypted with AES-256-GCM; start is refused with a weak key in production-like settings |
| Cookie | HttpOnly, SameSite=Lax, Secure when configured. Weakened today because the same value is also returned in JSON |
| Sign-out | Revokes locally and upstream, and reports the upstream result |
| Logs | Secrets removed before writing |

## Gaps, proposed for M02

| Gap | Risk | Control |
|---|---|---|
| Session ID in JSON and in plain text in the database | Script or a database reader could take over a live session | Remove from responses; store only a hash |
| Secret kept after sign-out | More secrets than needed if the database leaks | Erase on revocation; delete expired rows daily |
| Ordinary passwords accepted | Cannot be revoked separately | Accept app passwords only |
| Plain HTTP allowed by default in Compose | Passwords could cross the network unprotected | Off by default; lasting warning on screen when used |
| No CSRF token | SameSite=Lax blocks most cases, not all | Token on every write |
| No CSP or security headers | Injected script would run | Strict CSP, `nosniff`, frame and referrer rules |
| No rate limits | Password guessing, address scanning through `/servers/discover` | Limits by address and account |
| Plain `poll_token` | Database reader could finish a pending sign-in | Encrypt; delete after use |
| API documentation public at `/api/docs` | Extra information | Off in production |
| Key is hashed once | Weak keys are easier to guess | Require 32 random bytes |

## Threats

| Threat | Answer |
|---|---|
| Another account's data | Account filter in the data layer, two-account tests |
| Stolen device | Our server keeps an encrypted copy of that device's own app password and uses it to revoke the password upstream. Biometric lock and system keystore protect the device meanwhile |
| Someone else sets up the server first | A setup code printed on the machine; setup closes for good afterwards |
| Harmful file in preview | Separate origin, no scripts, size limits |
| Leaked public link | Expiry and password from server policy; revoke at once |
| Path tricks in sync | Normalisation in `sync-contracts`; writes stay in the chosen folder |
| Harmful extension | Signed manifest, scoped token, sandbox (M09) |
| Tampered update | Signature check before installing |

## AI

| Topic | Rule |
|---|---|
| Providers | One gateway. Ollama is the default; OpenAI, Anthropic and Gemini are off until an administrator adds them |
| Model choice | Administrator allows models; the answer names the model used |
| Local and external | Content leaves the server only if the administrator enabled the provider and the person gave that source a second, separate permission |
| Data access | Only chosen sources, and only files the person can open at that moment |
| Retrieval | Passages carry owner, path and ETag; changed or forbidden passages are dropped |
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

In environment files or Docker secrets, never in the repository. Rotating the encryption key needs re-encryption or a new sign-in; M02 must pick one.
