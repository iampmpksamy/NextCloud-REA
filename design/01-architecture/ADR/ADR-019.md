# ADR-019: Apps are approved with a code in the browser

**Status:** Accepted with M01-R2, 2026-12-23. Applies from M02. A prototype exists.

## Context
Desktop and phone apps need access without handling the password or the second factor.

## Decision
The app shows a short code. The person signs in to the web, compares the code and approves. The app then gets its own token, stored as a hash on the server and in the system keystore on the device. The person can also refuse it. When app and browser are on the same phone, the page repeats the code and returns to the app through a verified link; only the app that started can finish, because it holds a second secret. On two devices the person compares the codes. The code works once, for 10 minutes. A QR code may fill in the server address, but never replaces the comparison. A token ends after 90 days without use, or at once when revoked. ADR-011 stays valid.

## Rejected alternatives
- Password typed into each app: every app would see it.
- A separate OAuth server: more to run than one household or office needs.

## Consequences
Every device is listed and revoked on its own. Somebody can be tricked into approving a foreign code, so the page names the device and what it will be able to do.
