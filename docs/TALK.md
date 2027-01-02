# Talk

Messages and calls between people on this server, two at a time or in groups. In the browser under Talk.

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

## Calls

- **Call** rings on every open page of everybody in the conversation, for 45 seconds. They can answer, decline, or reply with a message. Without an open page nobody hears it: closed browsers and phones do not ring.
- Your camera is off until you turn it on. You can also mute yourself, share your screen or one window, and raise your hand. Without a microphone you can listen.
- A call goes on while you open other pages here. A bar above the page leads back. Closing or reloading the page ends it for you.
- If the connection breaks for a moment, the call goes on by itself. Whoever stays away for longer than 30 seconds is taken out, and can join again. This never happens by itself, so no microphone turns itself on.
- Answering on one device stops the ringing on the others. You are in a call with one device at a time.
- What stays is one line in the conversation: how long the call was, or that it was missed. **Calls are not recorded.**

**Up to 8 people.** Each browser sends its voice and picture to each of the others. With many cameras, the upload of a home connection is often the limit: up to 1 Mbit/s for each other person, and 2.5 Mbit/s for a shared screen. Then turn cameras off.

Voices and pictures are encrypted from browser to browser and do not go through this cloud. The cloud knows who was in a call and when. The browsers find each other through this cloud, so whoever controls the server could put themselves in between. In a call the others can find out the internet address of your connection.

## Planned meetings

The button with the calendar above a conversation plans a meeting: a title, a start and an end, up to 24 hours long. Everybody in the conversation sees it there in their own time zone, the next one also at the top. With "Add to my calendar", there and at each meeting, it goes into the first of your own calendars, with the address of the conversation as the place. The call is the one of the conversation.

- Nobody gets a mail, and it does not ring by itself. Your calendar app can remind you, if it is connected to your [calendar](CALENDAR.md).
- Whoever has planned it can cancel it, and so can those who manage the group. If whoever planned it is not there any more, everybody can. All read at the end of the conversation which meeting was cancelled. **It stays in the calendars of those who have put it there.** It cannot be moved: cancel it and plan another one.
- Whether the others have time is not shown, and only people with an account here can come. For guests from outside, invite them in the calendar; they cannot join the call.

## Who is online

A green dot: this person has a page of this cloud open right now. Only people who share a conversation with them see it, and only after something was written there. It cannot be turned off yet.

## Accounts that are removed

What a removed person has written stays for the others, as "Removed account". Nobody can write to them any more. Conversations in which nobody is left are deleted.

## Limits

100 people in a group, 500 conversations in the list of a person, 10,000 characters in a message, one file with it.

## For administrators

### Calls from outside your network

Browsers allow microphone and camera only over HTTPS, or on `localhost`.

Inside one network, calls work at once. Between two networks, for example a phone network and your home, most need a **TURN server**, which passes on what the browsers cannot send directly. It sees only encrypted data. The page says so if a call does not connect and there is none. It is in this project, turned off:

1. Write this into `.env`. Join it with other files for Docker with ":", if you have any.
   ```
   COMPOSE_FILE=docker-compose.yml:infrastructure/docker/calls.yml
   # The public address (IPv4) of your connection or of this machine
   TURN_ADDRESS=203.0.113.5
   # Only behind a router: the address of this machine in your own network
   TURN_BIND=192.168.1.20
   # Make one with: openssl rand -hex 32. Below 32 characters, the container "services" does not start.
   TALK_TURN_SECRET=
   ```
2. Open port 3478 (UDP and TCP) and the ports 49160 to 49999 (UDP) in the firewall. In a router, forward them to this machine.
3. Run `docker compose up -d`.

- Only whoever joins a call gets access to it, for 6 hours. It passes nothing on to private addresses or to its own, so nobody gets into your network or this machine through it. If this machine has more public addresses, those can be reached: close what should not be open there in the firewall.
- The access cannot be taken back before its time, also not when an account is blocked. With it, nobody gets into a call, but traffic can go over your connection.
- If your public address changes, `TURN_ADDRESS` has to change too. IPv6 is not used for it.
- It helps if one of two people cannot be reached. If both are in networks that let out nothing over UDP, there is no call, and neither where port 3478 is closed.
- A call of two over it takes about 2 Mbit/s of your upload with cameras on, and up to 5 with a shared screen. With more people it grows fast.
- You have another TURN server already? Leave the file out and set `TALK_TURN_URLS` and `TALK_TURN_SECRET`. It has to know `use-auth-secret`, as coturn does.

### Everything else

- Messages come at once over a line that stays open (WebSocket, `/api/v1/talk/signaling`). A proxy of your own in front has to let it through: in nginx `proxy_http_version 1.1`, `Upgrade` and `Connection`; Caddy and Traefik do it by themselves. Without it Talk still works, and new messages show up after up to 15 seconds.
- Signing out, blocking an account or taking away a device ends its line within about 30 seconds.
- Conversations are in the database, and so in every backup. Going back to an earlier state **on the running server** leaves them as they are now.
- The container `services` does this, as for mail. If it stands still, files and everything else go on.
