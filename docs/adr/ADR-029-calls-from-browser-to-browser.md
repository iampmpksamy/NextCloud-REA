# ADR-029: Calls from browser to browser

**Status:** Accepted by the owner, 2 January 2027. Built in M07.

## Context
People who talk with each other here also want to call, with a camera and a shared screen. Browsers have WebRTC for it. What is open is where voices and pictures go: directly between the browsers, or through a server that hands them out.

## Decision
- **Directly, each browser with each other one,** for up to 8 people. Voices and pictures never come through our program. They are encrypted between the browsers.
- **Our part only brings them together,** in `dainas-server` over the line that Talk has open anyway. It says who is in a call, rings, and passes on what two browsers need to find each other, only between lines that are in the same call. A call is in memory and not in the database. After a restart the pages that are in a call say so again, so it goes on. They are believed for 90 seconds. Later than that, whoever was taken out has to join again with a click.
- **Of two, whoever came later begins to connect.** So they never both do.
- **coturn as a container of its own,** only if the administrator turns it on, for networks that let nothing directly through. It is chosen by the checksum of the image. Whoever joins a call gets a name and a password that end after 6 hours. The name does not say who it is, and stays the same for an hour, so that one person cannot use up all places. Private addresses are refused, and so is the address of the TURN server. Otherwise it would pass packets to other programs on the same machine, which would take them for its own. The price: it helps only if one of two people can do without it.
- **No server of others.** Without the TURN server of their own, browsers only try the addresses that they know themselves. We name no public STUN server, because it would learn who calls from where.

## Rejected alternatives
- A server that hands out the pictures (for example LiveKit or mediasoup): needed for larger groups. It is a service of its own with much load, and sees the calls unless the browsers encrypt once more. It stays possible later behind the same buttons.
- Jitsi Meet beside ours: a second program with its own pages and accounts.

## Consequences
- With more than about four cameras, the upload of a home connection is the limit.
- Calls between two networks mostly need the TURN server, and so open ports. Who does not want them has calls at home only.
- No recording on the server. If it comes (M08), a browser has to make it.
