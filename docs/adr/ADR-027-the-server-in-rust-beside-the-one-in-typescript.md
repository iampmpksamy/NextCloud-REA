# ADR-027: The server in Rust, beside the one in TypeScript

**Status:** Proposed, 2027-01-01. Built with the mail of M06. The owner decided on 1 January 2027 that new parts of the server and of the apps are written in Rust, and that pages in the browser stay in TypeScript. This document says how the two servers fit together.

## Context
The server is written in TypeScript (NestJS) and works. It is not rewritten. Mail is the first new part: it speaks with servers of strangers, keeps connections open and takes apart what anybody in the world can send.

## Decision
- **One program, `dainas-server`,** in `crates/server`, holds all new parts. It runs in a container of its own, `services`. Nginx sends it the addresses that belong to it, `/api/v1/mail/`, `/api/v1/office/`, `/api/v1/boards/`, `/api/v1/cards/` and `/api/v1/talk/`. Everything else goes to the API as before.
- **Only the API knows who somebody is.** For each request the Rust part shows it the cookie and the other headers of the person and asks `/api/v1/auth/check`. A write is asked about as a write, so the protection against foreign pages counts too. Signing out, blocking and the second factor work at once, and the rules are in one place.
- **Files only through the API,** with the rights of the person. The Rust part has the data folder read-only, and only for `server-key`.
- **One list of database steps,** the one of the API. The Rust part starts after it and never changes tables.
- **What a stranger wrote is taken apart in a process of its own,** the same program started again, with at most 8 seconds and 768 MB of memory: showing a mail, and also taking an attachment or a draft out of it. If it breaks or takes too long, only this mail is shown as plain text, or not at all.
- **Mails stay at the provider.** They are not copied into our database. What was opened stays in memory for ten minutes.
- **Nobody takes all the room.** What costs much, such as opening big mails and fetching pictures, has a limit for everybody together and a smaller one for each person. So one whose mail server does not answer keeps nobody else waiting.
- Addresses that somebody types in go through the same rules as in the API: private ones only if `ALLOWED_PRIVATE_HOSTS` names them, no connection without a checked certificate, and the address that was checked is the one that is called.

## Rejected alternatives
- Rust inside Node, as a native module: an error there takes down files and sign-in with it.
- Sessions checked by the Rust part itself: two places that have to agree about every rule for signing in.
- A copy of all mails in our database: a second mailbox to keep in step, to back up and to protect, for a faster search.
- One service for each part: more containers to look after on a small server at home.

## Consequences
- There is one more image and container. Measured at rest it needs a few MB of memory. If it stands still, mail stands still; files and everything else go on.
- The rules for addresses and for the server key exist twice, in both languages. The Rust part is tested with a value that the API has sealed, and with its own list of addresses. Whoever changes one side has to look at the other.
- Searching mails is as good and as fast as the provider's server.
- Cleaning the HTML needs `ammonia`, which brings two small libraries under the MPL-2.0, `cssparser` and `dtoa-short`. The owner agreed to them on 2 January 2027, together with those of the desktop app ([licence audit](../LICENSE-AUDIT.md)).
