# ADR-023: Push without depending on us

**Status:** Accepted with M01-R2, 2026-12-23. Applies from M05. The owner decided to build without push first; whether to run a relay is decided before M05.

## Context
Apple and Google accept push messages only from the publisher of an app. That key cannot be given to every self-hosted server.

## Decision
- Everything works without push. The app asks the server when it is opened and when the system allows background work.
- Android: UnifiedPush, with a service the person chooses.
- iPhone and Android: an optional small relay run by the publisher. It receives a random device number and the signal "ask your server", never a name, text or address of a file. It is off until the administrator turns it on.
- An owner who builds the apps with own keys needs no relay.

## Rejected alternatives
- Keys inside every server: they would leak and could be blocked for everybody.
- Relay as a requirement: the server would no longer be independent.

## Consequences
Without push, a phone does not ring for a Talk call when the app is closed. The app says so. The relay is a service that somebody has to run and pay for; this is the owner's choice before M05.
