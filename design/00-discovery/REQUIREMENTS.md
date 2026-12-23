# Requirements

Every feature with its role, permissions, inputs, outputs, rules, errors and acceptance criteria is in [FEATURE-REGISTRY.json](../07-implementation-plan/FEATURE-REGISTRY.json). This page holds what applies across features.

## Approved requirements

The 155 tasks in the approved brief (M01.01 to M12.14). 80 of the 81 features trace to the brief. Tasks and features are linked in [TRACEABILITY-MATRIX.csv](../07-implementation-plan/TRACEABILITY-MATRIX.csv).

## Proposed by this design, not yet approved

| ID | Proposal | Why |
|---|---|---|
| F-AUTH-06 | Hand password recovery to the upstream server | People will look for it at sign-in; we do not own the password |
| Security set | Hidden and hashed session ID, secrets erased at sign-out, CSRF token, security headers, rate limits, encrypted poll token (M02) | Gaps in the code today |
| Token changes | Four darker light-theme colours and one new control border | Shipped values miss WCAG AA |
| Navigation | Setup steps leave the permanent menu; release status moves to Settings | They are not daily destinations |

Five more features have no task of their own in the brief but come from its text or the existing code: F-CONN-02, F-CONN-05, F-HOME-01, F-SET-02, F-RDM-01.

## Qualities

| Area | Requirement | Checked by |
|---|---|---|
| Integrity | Checksum matches after every transfer; no silent overwrite | M03 and M04 fault tests |
| Isolation | No account can read another's files, preferences or diagnostics | Two-account tests on every route |
| Accessibility | WCAG 2.2 AA; targets at least 24 px on web, 44 pt on iOS, 48 dp on Android | Validator now, assistive technology in M12 |
| Privacy | No content sent to an external model without consent per source | M08 tests |
| Performance | Proposed budgets: folder of 1,000 items usable in 2 s on a LAN; interaction response under 200 ms | Not measured yet |
| Offline | Mobile and desktop open files marked offline without a network | M04, M05 device tests |
| Language | All text external to code; dates and numbers by locale | M02 onward |

## Assumptions

1. The upstream server is Nextcloud-compatible. 35.0.3 is the analysed reference.
2. Office, Talk, Calendar, Contacts, Mail, Notes and Boards depend on apps that may not be installed upstream.
3. One developer works with AI assistance; the brief's week ranges are estimates.
4. Local AI hardware varies, so model size is an administrator's choice.

## Decisions waiting for the owner

Listed once, in [DESIGN-APPROVAL.md](../DESIGN-APPROVAL.md).
