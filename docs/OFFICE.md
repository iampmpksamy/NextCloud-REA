# Word, Excel and PowerPoint files

Open and change documents in the browser, also several people at the same time. 6DAiNAS Cloud brings no editor of its own. It works with an **office server** in a container beside it: Collabora Online, in its free Development Edition. It is off until an administrator turns it on.

## Use

- Click a document in Files, in the search, on Home or under Shared. Without an office server it is downloaded, as before.
- **New document** in Files makes an empty Word, Excel or PowerPoint file. Until you write something in it, it has 0 bytes, and some other programs do not open it.
- It is saved while you work, and when you go back. The line under the name says how it stands: "Not saved yet" stays until the file has really arrived in Files. If that does not work, the page says so before you leave.
- Each time it is saved there is an older version: button **Versions**.
- Whoever has the document open at the same moment is shown at the top. Everybody with the right to change the file can write in it at once. Whoever may only look sees what the others write.
- While somebody writes in it, the file is locked for everything else: uploads, sync, WebDAV. It can be read. The lock has the name "Office" and ends when the last one has closed the document, or after 30 minutes.

| Opens | Endings |
|---|---|
| To change | `docx` `xlsx` `pptx`, `odt` `ods` `odp` `odg`, `doc` `xls` `ppt`, `rtf` `csv` and the kinds with macros or templates |
| As before, in the viewer | PDF, pictures, text |

Which ones exactly is said by the office server.

## Turn it on

It needs about 2 GB on the disk and 1 to 3 GB of memory, more with many people.

1. Choose the address under which browsers reach the office server. It is another one than that of the cloud: another name (better), or the same one with another port.

   | How people reach the cloud | `OFFICE_ADDRESS` | `OFFICE_HTTPS` |
   |---|---|---|
   | `https://cloud.example.com` | `https://office.example.com` | `true` |
   | `http://192.168.1.20:8080` in the home network | `http://192.168.1.20:9980` | `false` |
   | `http://localhost:8080` | `http://localhost:9980` | `false` |

   If the cloud has HTTPS, the office server needs it too. Otherwise browsers refuse to show it.

2. Add to `.env`:

   ```
   COMPOSE_FILE=docker-compose.yml:infrastructure/docker/office.yml
   OFFICE_ADDRESS=https://office.example.com
   OFFICE_HTTPS=true
   ```

   If you use `backup.yml` or `subnet.yml` already, join all files with `:`.

3. With HTTPS, the web server in front gets a second name. With Caddy:

   ```
   office.example.com {
       reverse_proxy 127.0.0.1:9980
   }
   ```

4. `docker compose up -d --build`, then open a document. If it does not open: `docker compose logs office services`. After a start of the office server it can take a minute until documents open and "New document" is there; reload the page then.

| More in `.env` | |
|---|---|
| `OFFICE_PORT` | Another port than 9980 on this machine |
| `OFFICE_MEMORY` | The most memory it may take, `3g` unless you say otherwise |
| `OFFICE_HOME=false` | More than 10 documents and 20 people at once. The Development Edition then shows its welcome page now and then, which cannot be turned off |

To turn it off, remove `office.yml` from `COMPOSE_FILE` and run `docker compose up -d --remove-orphans`.

## What the office server can reach

- It gets one file at a time, with a token that is good for this file, for 12 hours, and only as long as the person is signed in. **Signing out ends the work in the document too**: save before. Changing to another account in the same browser does not.
- Whoever signs out, is blocked or loses the file is out of the document within about 30 seconds, also while others go on. Until then they can still read and write in it.
- It has no connection to the internet, to the database or to the folder with the files. Pictures and data that a document fetches from the internet are therefore missing.
- It runs without any special rights. Its administration, and its addresses for turning files into others, cannot be reached from outside.
- Files go through its memory and a temporary folder. It keeps none of them.

## Good to know

- The Development Edition is made by Collabora for trying things out and for home use, and comes without support. For a company there is a paid edition that speaks the same language.
- Documents can look a little different than in Microsoft Office, mostly because of missing fonts. Files with macros can be opened; the macros do not run.
- No documents larger than 500 MB, and at most 30 open at once for one person.
- Not in public links: whoever has one downloads the file.

**Tested** with Collabora Online 26.04.7.1 in Chromium. **Not tested:** other office servers, other browsers, phones, more than two people at once, files made by Microsoft Office itself.
