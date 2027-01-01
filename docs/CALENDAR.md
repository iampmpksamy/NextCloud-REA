# Calendars, tasks and contacts

They are in the browser under Calendar, Tasks and Contacts, and in other programs over CalDAV and CardDAV: calendars and address books of phones, Thunderbird, and so on.

## Whose they are

| Place | Who sees it | Who changes entries | Who makes, renames or deletes the calendar |
|---|---|---|---|
| Your own | Only you | You | You |
| Of a workspace | All members | All members | Owners and managers |

A single calendar cannot be shared with somebody outside. Make a workspace for it.

**Deleted with it:** a calendar takes its events and tasks along, and a workspace its calendars and address books. There is no trash for them. When an administrator deletes an account and gives the files to somebody else, the calendars and contacts are not given along: they are deleted.

## Connecting a phone or a program

1. In the browser: Settings, **Other apps**, "New app password", and choose "Calendars, tasks and contacts".
2. Copy the password. It is shown only this once.
3. In the app: the address from the same page, such as `https://cloud.example.com/`, your username, and the app password.

Most programs find the rest by themselves. This password opens no files, and a password for files opens no calendars. "Remove" ends it at once.

HTTPS is needed. If your own reverse proxy stands in front, it has to let through `/.well-known/caldav`, `/.well-known/carddav` and `/dav`, with the methods `PROPFIND`, `REPORT`, `PROPPATCH` and `MKCALENDAR`.

## Events

- An event has a time zone. What repeats stays at the same time of the clock when the clocks change.
- One date of something that repeats can be changed or deleted alone, or all of them. "This and all following" is not there.
- The first date always counts, also when it does not fit the rule.
- Guests get a mail only if you choose so when saving. Your account needs a mail address, and an administrator has to set up mail. Up to 300 mails a day for each person. Answers go to your address as a mail: the server does not read them, so the page does not show who comes.
- Only whoever made an event can change its guests. Other members can move it, but then nobody is told.
- Done with a task that repeats: it moves to its next date.
- The server sends no reminders. They are kept, and the program on the phone rings.

## Limits

| What | How much |
|---|---|
| One entry | 1 MB |
| One calendar or address book | 20,000 entries and 200 MB |
| One place (yours, or a workspace) | 50 calendars and address books |
| Contacts shown in the browser | 10,000 |

They do not count towards the storage limit.

## With other programs

- The text of a program is kept exactly as it came. What the browser does not know stays in it, also after a change in the browser.
- A program that has not seen the newest state is refused, so no change gets lost.
- Not possible over CalDAV: letting the server work out the dates of a repeating event (`expand`), free and busy times, and invitations between people of this server.
- Names in the old vCard 2.1 with "quoted-printable" are not decoded in the browser. They stay as they are.
- Tested with `vdirsyncer` 0.21. **Not tested:** iPhone, Android (DAVx⁵), Thunderbird, Outlook.

## Backup

They are in every backup. A restore onto a new machine brings all of it back. **Going back to an earlier state on the running server leaves calendars and contacts as they are now**, as it does with people and rights: only files go back. Calendars of a workspace or person that was deleted since come back together with it.
