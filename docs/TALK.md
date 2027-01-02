# Talk

Messages between people on this server, two at a time or in groups. In the browser under Talk. **Voice and video calls are not built yet.**

## Conversations

| | Two people | A group |
|---|---|---|
| Who begins | Anybody, with anybody who has an account here | Anybody |
| Who reads it | Both | Everybody in it, from the moment at which they were added |
| Who adds and removes people, renames and deletes it | Nobody | Those who manage it. At first this is whoever made it |
| How to get out | Hide it. It comes back with the next message | Leave. If nobody is left who manages it, whoever was there first does |

The other person hears of a conversation of two with the first message. Administrators have no page to read conversations of others. They can read the database, so nothing here is encrypted against them.

## Messages

- Enter sends, Shift and Enter begins a new line. Text stays as it was typed; web addresses can be clicked.
- A message that could not be sent stays there with "Not sent". If the server could not be reached, it is tried again by itself, and what you write after it waits for it. You can also try again, change it or discard it. Sending it again never makes two of it.
- Under your last message stands "Sent" or "Read". In a group it says who has read it.
- You can delete your own messages. They are then gone for everybody, and "Message deleted" stays in their place. **There is no trash.** Messages cannot be changed after they were sent.
- What you have not read is counted beside the conversation and beside Talk in the menu. There are no messages by mail and no notifications outside the page.

## Files

- Choose one that lies here already, or one from your computer. That one goes into the folder "Talk" of your files.
- Sending a file shares it with everybody in the conversation, only for viewing. If it cannot be shared with all of them, the message goes out anyway, and the page tells you. An item can be shared 100 times.
- **Deleting the message does not end the sharing**, and neither does leaving the group. End it under Shared.
- Somebody who is added to a group later cannot open files that were sent before.

## Who is online

A green dot: this person has a page of this cloud open right now. Only people who share a conversation with them see it, and only after something was written there. It cannot be turned off yet.

## Accounts that are removed

What a removed person has written stays for the others, as "Removed account". Nobody can write to them any more. Conversations in which nobody is left are deleted.

## Limits

100 people in a group, 500 conversations in the list of a person, 10,000 characters in a message, one file with it.

## For administrators

- Messages come at once over a line that stays open (WebSocket, `/api/v1/talk/signaling`). A proxy of your own in front has to let it through: in nginx `proxy_http_version 1.1`, `Upgrade` and `Connection`; Caddy and Traefik do it by themselves. Without it Talk still works, and new messages show up after up to 15 seconds.
- Signing out, blocking an account or taking away a device ends its line within about 30 seconds.
- Conversations are in the database, and so in every backup. Going back to an earlier state **on the running server** leaves them as they are now.
- The container `services` does this, as for mail. If it stands still, files and everything else go on.
