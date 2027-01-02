# Files for other apps (WebDAV)

Programs that know WebDAV can open, save and delete your files: file managers, backup scripts, scanners. For keeping a folder on a computer the same as on the server, use [the sync program](SYNC.md) instead: it knows what has changed, and continues after a broken connection.

## Setting it up

1. In the browser: Settings, **Other apps**, "New app password". Give it the name of the app and the machine.
2. Choose "Files", and copy the password. It is shown only this once. For calendars and contacts see [CALENDAR.md](CALENDAR.md).
3. In the app: the address from the same page, such as `https://cloud.example.com/dav/files`, your username, and the app password.

The password of your account does not work there. Each app gets an app password of its own, so that a lost machine can be shut out alone: "Remove" ends it at once.

HTTPS is needed. Without it everybody on the way can read the password, and Windows refuses to connect.

If your own reverse proxy stands in front, it has to let through files of any size and the methods of WebDAV (`PROPFIND`, `MKCOL`, `MOVE`, `LOCK` and so on) for `/dav`, and keep the `Host` header.

## What you see

| Folder | What is in it |
|---|---|
| My files | Your personal files |
| The names of your workspaces | Their files. If two have the same name, both get a piece of their ID, such as `Team (3f2a)` |
| Shared with me | What people have shared with you. Shared for viewing: nothing can be changed |

- What an app deletes lies in the trash. The content of a file that it replaces stays among the versions for 90 days, also when it writes a new file first and then gives it the old name.
- Nothing can be moved into or out of a shared folder, only copied.
- A name can change: when a second workspace or share of the same name comes, the plain name works for neither of them. So a script never writes into the wrong place. Give it the new address.
- Workspaces are made and shares are given in the browser.
- Names that not every system can use are refused, as everywhere on this server.

## Locks

Some programs, such as Office, lock a file while you work on it. Others can read it then, but not change, rename or delete it. In the browser a lock sign stands beside its name: it says who has the file, since when, and lets you work on a copy.

A lock ends when the program closes the file, and after 30 minutes without a sign of it. An owner or manager can end it earlier and has to say why; whoever held it reads that.

## Limits

- A file is sent in one piece. After a broken connection it starts from the beginning.
- Folders cannot be locked, and properties of programs are not kept. Programs are told so.
- The whole tree cannot be asked for at once, only folder by folder.
- Tested with `rclone` and the test program `litmus`. **Not tested:** Windows Explorer, Finder, Office, apps on phones.
