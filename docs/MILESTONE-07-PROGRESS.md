# Milestone 07: progress

Talk: messages, groups and calls. Made from the branch of M06. **Begun; nothing of it is released.** M05 (apps for phones) waits for things that only the owner can get: a Mac, accounts for signing and real phones.

| Work package | State |
|---|---|
| Messages, groups, files in them | Built: [guide](TALK.md) |
| Calls with voice and video, sharing the screen | Not begun |
| Planned meetings with a place in the calendar | Not begun |
| Ringing on closed phones | Needs the apps of M05 and a decision about the push relay |

The server part is `crates/server/src/talk`, in Rust. Everything is stored with plain requests, so the page always knows whether a message arrived. The open line only tells the others at once. Whoever was away asks for what has changed since.

**Different from the design:** no mute for a conversation, and no blocking of a person yet. Recording belongs to M08.

## Database

Step 21. New tables: `talk_rooms`, `talk_members`, `talk_messages`.

## Tests

| What | Where |
|---|---|
| Rights, groups, files, sending once and only once, missed messages, the open line, limits | `tests/server/talk.test.ts`, `cargo test -p dainas-server` |
| Going back to a backup leaves conversations as they are | `tests/server/copies.test.ts` |
| The pages with two and three people, without a connection, in a narrow window | `tests/e2e/talk.test.ts`, `accessibility` |
| Seven protections switched off one by one | `tests/protections.cases.mjs` |

**Not tested:** Firefox and Safari, a real phone, many people at the same time.
