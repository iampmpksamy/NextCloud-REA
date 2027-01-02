# Mail

Read and send mail in the browser, with mailboxes that you have already, at any provider that offers IMAP and SMTP. 6DAiNAS Cloud is not a mail server: it gives out no addresses and receives nothing by itself.

## Connect a mailbox

Settings, **Mailboxes**, "Connect a mailbox". You need your address, the username and password, and the names of the two servers, which your provider publishes. They are tried before anything is stored.

| Provider | What to do |
|---|---|
| Gmail, iCloud, Yahoo | Switch on sign-in in two steps there, make an **app password** and enter that one |
| Microsoft (Outlook.com, Microsoft 365) | **Not possible.** They only let in programs registered with Microsoft (OAuth), which is not built |
| Most others | Your usual password, or an app password if they offer one |
| A mail server in your own network | The administrator names it in `ALLOWED_PRIVATE_HOSTS`, see [Install](INSTALL.md#mail) |

- Only encrypted connections, by TLS or STARTTLS, and only to a server whose certificate can be checked. Certificates that you have made yourself are not accepted.
- Up to 5 mailboxes for each person. Nobody else can open them, administrators neither.
- The password is encrypted with the key of the server. It is never shown again, and it is asked for again when the servers or the username change.
- Connecting and disconnecting is in the audit log, with the address, without the password.

## Where the mails are

They stay at your provider. The server asks for what you open and keeps it in memory for about ten minutes. So nothing of it is in the backup of 6DAiNAS Cloud: only the address, the servers and the encrypted password are. Whoever disconnects a mailbox deletes no mails.

## Reading

- Folders, with those for drafts, sent mails, archive, junk and trash recognised. The newest 50, then more. The search runs at the provider, in one folder, and is as good as theirs.
- **Pictures from other servers are not loaded** until you ask, mail by mail: loading them tells the sender that you have read it. Then the server fetches them, over HTTPS on the usual port only and never from your own network, so the sender does not see your address in the net.
- What a mail brings along as a program is removed, and it is shown in a closed frame from which nothing can run.
- A mail with more formatting than can be cleaned in 8 seconds is shown as plain text. One that cannot be taken apart at all is not shown, and the page says so.
- Deleted mails go to the trash. From the trash, the junk folder and the drafts they are deleted for good, after a question.

## Writing

- Plain text. Answers quote the text of the other mail. If you go on with a draft that another program has written with formatting, the formatting is lost.
- A draft is stored at your provider, about 3 seconds after you stop typing.
- Forwarding takes the attachments along, also the pictures inside the text.
- If the same draft was changed in another window or program meanwhile, nothing is overwritten: you choose between keeping yours as a draft of its own and dropping it.
- A mail without subject and text is sent only after a question. Enter in a field does not send.
- After "Send" there are **10 seconds to undo**. If the server is switched off in that time, it sends the mail before it stops.
- If it is not certain whether a mail has left, the page says so and does not send it again by itself. Mails that were refused are still named after the page is loaded anew.
- Attachments come from Files. They are added when the mail is sent, up to 25 MB together. In the draft at your provider only their names are written, so another program does not see them there.
- Up to 100 recipients. The server does not add addresses by itself yet: names from Contacts are not suggested.

## Limits

| What | How much |
|---|---|
| A mail that can be opened | 40 MB |
| A picture from another server | 10 MB |
| Attachments of one mail | 50 files, 25 MB together |
| Changing several mails at once | 200 |

Mail opens only in the browser. An app password or a connected computer does not open it.

**Not there:** rules and filters, signatures, an inbox for several mailboxes together, encryption of mails (PGP, S/MIME), notifications about new mails.

**Tested** with Dovecot 2.4 and a small server for outgoing mail. **Not tested:** any real provider.
