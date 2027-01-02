# Milestone 07: progress

Talk: messages, groups and calls. Made from the branch of M06. **Part of 0.4.0, which is prepared and not published yet.** M05 (apps for phones) waits for things that only the owner can get: a Mac, accounts for signing and real phones.

| Work package | State |
|---|---|
| Messages, groups, files in them | Built: [guide](TALK.md) |
| Calls with voice and video, sharing the screen | Built: [guide](TALK.md#calls), [ADR-029](adr/ADR-029-calls-from-browser-to-browser.md) |
| Planned meetings with a place in the calendar | Built: [guide](TALK.md#planned-meetings) |
| Ringing on closed phones | Needs the apps of M05 and a decision about the push relay |

The server part is `crates/server/src/talk`, in Rust. Everything is stored with plain requests, so the page always knows whether a message arrived. The open line only tells the others at once. Whoever was away asks for what has changed since.

**Different from the design:** no mute for a conversation, and no blocking of a person yet. The address for joining a call gives the access to the TURN server, not one of its own. The quality cannot be chosen. A meeting is a message with a time, not an address of its own. It does not show who is free, because nobody can share that yet, and has no guests from outside. The summary of a meeting belongs to M08. Recording belongs to M08.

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

### Calls

Another independent review on the same day, of the calls. One P0, five P1 and ten P2. Nobody has looked at the changes again.

| Found | Now |
|---|---|
| P0: over the TURN server, somebody signed in could reach programs on the same machine, as if they were on it | It refuses its own address, tried with a real coturn |
| P1: the camera stayed on after the call if the button was pressed twice | The second press does nothing while the browser asks |
| P1: microphone and camera stayed on when the session was ended from somewhere else | The call ends, and the page asks to sign in |
| P1: answering a call that was over at that moment rang the other one back, also after "Decline" | An answer counts only for that call, and declining stops it |
| P1: a page that had been away joined again by itself, and threw out the phone that had taken its place | It is told that it was away for too long |
| P1: one error of the server while coming back ended the call | It tries again |
| If the database did not answer at the wrong moment, it rang for ever | The news is sent again, and the page asks after a minute |
| Signing out in the menu counted as a lost line | The others see it at once |
| One person could get any number of names for the TURN server | One for each hour |
| Two people who joined at the same moment could miss the TURN server | What arrives too early waits |
| What did not fit to a slow page was lost without a word | The page is cut off, and connects anew |
| The time in the call counted while it was still ringing; one person could be in many calls; "choose any button" for the sound did nothing; the keyboard got behind the page of the call; in very small windows the names were gone | Changed |

Left: a TURN secret that is too short keeps all of `services` from starting, as other wrong settings do. The access to the TURN server cannot be taken back within its 6 hours.

A third one on 2 January 2027, of the planned meetings. No P0, three P1 and nine P2. All are changed, and nobody has looked at the changes again.

| Found | Now |
| --- | --- |
| P1: if whoever planned a meeting had left, nobody could cancel it | Those who manage the group can, and everybody once whoever planned it is not there |
| P1: only the next meeting could be put into a calendar | Each one can, where it stands |
| P1: a cancelled meeting had no title any more, and did not count as unread | A line at the end says which one, and counts |
| An emptied start was ignored, and the old one planned | It asks for the start |
| After a lost answer, a changed time was silently not taken | The page says that the first try had arrived |
| The same meeting could be put into a calendar twice | It is looked for there first |
| In the hour that is there twice when the clocks go back, the calendar got the wrong one | Such a meeting is kept in UTC |
| With the button Back, the calendar could get another conversation's address | It gets the right one |
| The next meeting was sometimes old or missing | It is asked for again, and a slower answer does not count |
| An old error stayed after success | It goes |
| Screen readers were not told that it is in the calendar | They are, and the button keeps the focus. Not tried with a real one |
| A title that is too long was called a name | It says both |

## Database

Step 21. New tables: `talk_rooms`, `talk_members`, `talk_messages`.

## Tests

| What | Where |
|---|---|
| Rights, groups, files, sending once and only once, missed messages, the open line, limits | `tests/server/talk.test.ts`, `cargo test -p dainas-server` |
| Going back to a backup leaves conversations as they are | `tests/server/copies.test.ts` |
| The pages with two and three people, without a connection, in a narrow window | `tests/e2e/talk.test.ts`, `accessibility` |
| Meetings: which one is next, wrong times, cancelling, both calendars | `tests/server/talk.test.ts`, `tests/e2e/talk.test.ts` |
| Calls: who hears of them, missed and declined, a lost line, signing out | `tests/server/talk.test.ts` |
| Calls in Chromium with its own test microphone and camera: voice and picture arrive, sharing, three people, without a microphone, without the line to the server | `tests/e2e/calls.test.ts` |
| A call that can only go over a real coturn with our settings, and that private addresses are refused | The same, only if `tests/helpers/coturn.sh` has started one |
| Twenty protections switched off one by one | `tests/protections.cases.mjs` |

**Not tested:** Firefox and Safari, a real phone, a real microphone and camera, two real networks with routers between them, more than three people in a call, many people at the same time.
