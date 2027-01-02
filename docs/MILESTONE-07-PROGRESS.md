# Milestone 07: progress

Talk: messages, groups and calls. Made from the branch of M06. **Begun; nothing of it is released.** M05 (apps for phones) waits for things that only the owner can get: a Mac, accounts for signing and real phones.

| Work package | State |
|---|---|
| Messages, groups, files in them | Built: [guide](TALK.md) |
| Calls with voice and video, sharing the screen | Built, not reviewed yet: [guide](TALK.md#calls), [ADR-029](adr/ADR-029-calls-from-browser-to-browser.md) |
| Planned meetings with a place in the calendar | Not begun |
| Ringing on closed phones | Needs the apps of M05 and a decision about the push relay |

The server part is `crates/server/src/talk`, in Rust. Everything is stored with plain requests, so the page always knows whether a message arrived. The open line only tells the others at once. Whoever was away asks for what has changed since.

**Different from the design:** no mute for a conversation, and no blocking of a person yet. The address for joining a call gives the access to the TURN server, not one of its own. The quality cannot be chosen. Recording belongs to M08.

## Independent review

Somebody who had not written it read the code of messages and groups and tried it, on 2 January 2027. No P0, four P1 and nine P2. All are changed, and nobody has looked at these last changes again.

| Found | Now |
|---|---|
| P1: a group whose only manager had lost the account could never be changed again | Whoever was there first manages it, as long as nobody else does |
| P1: "Try again" could leave a message on "Sending…" for ever | It is sent, or says why not |
| P1: after an error a later message could go out before an earlier one | They wait for each other |
| P1: when the connection died without a word, for example after sleep, nothing new was shown | The server gives a sign of life, and the page opens another line when it is missing |
| A message that failed waited until the line was opened anew | It is tried again by itself |
| The other person saw an empty conversation before anything was written, and both saw who was online | Neither, before the first message |
| A file that was shared 100 times already kept the message from being sent | It goes out, and says so |
| People without an account could take all places for new lines | Nobody gets a line without a ticket |
| Signs that nobody sees, copied from other programs, made a message that could not be sent | They become line breaks or are left out |
| Others could fill the list of a person up to the limit, and a conversation of two never left it | Only who begins one is counted, and it can be hidden |
| A deleted message could show its text again if older ones were loaded at that moment | It stays deleted |
| A page that was closed at the wrong moment stored a message without telling the others at once | They are told |
| An open page kept its session alive when others wrote | It does not |

Left: anybody can add a person to groups, as often as they like. That person can leave.

## Database

Step 21. New tables: `talk_rooms`, `talk_members`, `talk_messages`.

## Tests

| What | Where |
|---|---|
| Rights, groups, files, sending once and only once, missed messages, the open line, limits | `tests/server/talk.test.ts`, `cargo test -p dainas-server` |
| Going back to a backup leaves conversations as they are | `tests/server/copies.test.ts` |
| The pages with two and three people, without a connection, in a narrow window | `tests/e2e/talk.test.ts`, `accessibility` |
| Calls: who hears of them, missed and declined, a lost line, signing out | `tests/server/talk.test.ts` |
| Calls in Chromium with its own test microphone and camera: voice and picture arrive, sharing, three people, without a microphone, without the line to the server | `tests/e2e/calls.test.ts` |
| A call that can only go over a real coturn with our settings, and that private addresses are refused | The same, only if `tests/helpers/coturn.sh` has started one |
| Fifteen protections switched off one by one | `tests/protections.cases.mjs` |

**Not tested:** Firefox and Safari, a real phone, a real microphone and camera, two real networks with routers between them, more than three people in a call, many people at the same time.
