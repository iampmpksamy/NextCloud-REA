# ADR-028: Documents in an office server beside ours

**Status:** Proposed, 2027-01-01. Built in M06. The owner has to agree with the choice of Collabora.

## Context
People want to change Word, Excel and PowerPoint files in the browser, also together. Nobody writes such an editor beside other work. There are two that can be run at home: Collabora Online (LibreOffice, MPL-2.0) and OnlyOffice (AGPL-3.0). Both speak WOPI, an open protocol of Microsoft.

## Decision
- **Collabora Online, Development Edition, as a container of its own.** It is not changed and not part of our program. It is turned on by the administrator with one more file for Docker, and chosen by the checksum of the image, so it changes only when we have tried it.
- **Our side is WOPI, in `dainas-server`.** It reads and writes the file at the API with the rights of the person, like the rest of that part ([ADR-027](ADR-027-the-server-in-rust-beside-the-one-in-typescript.md)). So each save is a version, counts towards the storage and is checked against locks.
- **The token** is sealed with the key of the server. Inside are the file, the end (12 hours) and the number of the session, not its cookie. For each request `dainas-server` names that session to the API, sealed with the key of the server and good for half an hour. So it goes on when the person changes to another account in the same browser, and ends when the session ends. Each reading and writing is asked at the API again. Neither the browser nor the office server can read it, and the address that takes it is not reachable from outside.
- **The line of the editor goes through `dainas-server`.** The office server asks who somebody is only when they come in, and stores under the name of any one of those who are there. So our part asks the API every 30 seconds whether the person may still be in the document, and cuts the line if not. Somebody with a changed browser who keeps the line of one document and names another on it is not noticed this way. They can only name one that they were allowed to open at that moment.
- **The lock** is the one of [ADR-022](ADR-022-file-locks.md), held by the name that the office server gives it. Everybody in the document shares it.
- **The editor has an address of its own** and is shown in a frame. Its pages and ours reach each other only by messages, and both check where a message comes from. Our web server stands in front of it, takes the cookies away, lets through only the addresses that the editor needs, compared as they were sent, and writes nothing down, because its addresses contain the token.
- **The office server has no way out.** It is in a network with nobody but our web server and `services`, without the internet, without any rights of the system.
- **"Saved" means: it is in Files.** The editor says "not modified" a moment earlier. The page waits for the answer of our own server.

## Rejected alternatives
- OnlyOffice: a free edition too, under the AGPL-3.0, without a limit of connections since version 9.4. Not tried. As it speaks WOPI, it stays possible later.
- Under the same address as the cloud: an error in the editor could then act as the person.
- The editor inside our image: two more GB for everybody.

## Consequences
- 2 GB on the disk and 1 to 3 GB of memory, for those who turn it on.
- Without special rights the office server shuts its documents off from each other with Landlock instead of folders of their own. It needs Linux 5.13 or later.
- Somebody has to look for new versions of the image, for errors in reading documents above all.
