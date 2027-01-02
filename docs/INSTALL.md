# Install and look after 6DAiNAS Cloud

**A test version. Keep a copy of your files somewhere else as well.** The server stores at most 5 GB until its [daily backup](#backup) works.

## What you need

- A computer that stays on, with Linux and 4 GB of memory
- Docker with the Compose plugin: `docker compose version` must print a version
- 10 GB of free disk space

## Start

```bash
cp .env.example .env
```

Open `.env` and set `POSTGRES_PASSWORD` to a long random text, for example the output of `openssl rand -hex 24`. Then:

```bash
docker compose up -d --build
docker compose logs api | grep "Setup code"
```

Open http://localhost:8080, enter the code and create the first administrator. The setup steps then check machine, address and storage. The code works only until an administrator exists.

The server has no screen? `http://localhost:8080` opens only on the server itself. From your own computer, run `ssh -L 8080:127.0.0.1:8080 you@server` and open the address there, or continue with the next section first.

Several codes in the log after a restart: the last one counts.

**Files lie on the disk as they are, not encrypted.** If somebody could take the disk, turn on the disk encryption of your NAS or system.

## Reach it from other devices

Change all four lines in `.env` together, then run `docker compose up -d`. `WEB_ORIGIN` is exactly the address that people type; links in mails and passkeys use it. If its name changes later, passkeys have to be added again.

**With a name and HTTPS (recommended).** Put a web server with a certificate in front. With Caddy on the same computer, this is all it needs:

```
cloud.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

```
WEB_BIND=127.0.0.1
WEB_ORIGIN=https://cloud.example.com
SESSION_COOKIE_SECURE=true
TRUST_PROXY_HOPS=2
```

A tunnel works the same way: it ends at `http://127.0.0.1:8080`, and brings name and certificate. Keep `WEB_BIND=127.0.0.1`: whoever could go around the web server in front could also avoid the limits for wrong passwords.

**Only in the home network, without HTTPS.** Passwords and files then travel unencrypted, and passkeys do not work:

```
WEB_BIND=0.0.0.0
WEB_ORIGIN=http://192.168.1.20:8080
SESSION_COOKIE_SECURE=false
TRUST_PROXY_HOPS=1
```

Never do this on a rented server or with an open port in the router. Docker opens published ports past most firewalls of the computer.

## Mail

Administration, Outgoing mail. It is used only after you entered the code from a test message. If the mail server is in your own network, name it in `.env`: `ALLOWED_PRIVATE_HOSTS=mail.home.lan`.

People can also connect their own mailboxes and read them in the browser: see [Mail](MAIL.md). That needs nothing from you, except for mail servers in your own network: they have to be in `ALLOWED_PRIVATE_HOSTS` too. Everybody who can sign in may then connect to these machines.

The container `services` does this. If it stands still, mail stands still and everything else goes on: `docker compose logs services`.

## Word, Excel and PowerPoint files

They are downloaded, unless you turn on the office server. How: [Office](OFFICE.md#turn-it-on).

## Where the data is

| Volume | Contents |
|---|---|
| `dainas_files` | All files, and `server-key`, which encrypts stored secrets |
| `dainas_database` | Accounts, names, versions, workspaces |

Docker shows them as `dainas-cloud_dainas_files` and `dainas-cloud_dainas_database`. Both belong together. With the database of another installation, or without `server-key`, the server refuses to start instead of guessing. An older copy of the same database it cannot refuse: see [below](#files-that-the-database-does-not-know). `docker compose down` keeps both volumes. **`docker compose down -v` deletes everything.**

Both volumes must lie on disks of this machine. On a network folder (NFS, SMB and the like) the server refuses to start, because files could be lost when the connection breaks. Backups may lie on one.

Keep a copy of the key somewhere else, for example in your password manager:

```bash
docker compose exec api cat /data/server-key
```

Set `POSTGRES_PASSWORD` only before the first start. The database keeps the first one.

## Sharing

People can share files with others on this server, and with everybody by a public link. In Administration, Sharing, you decide whether links are allowed, how long they may live, and whether they need a password. For links that work outside your network, the server must be reachable there, with HTTPS.

## Backup

The backup is encrypted, runs while people work, and copies only what is new.

1. Connect another disk, make a folder on it, and give it to the server: `sudo mkdir /media/backup-disk/6dainas && sudo chown 1000 /media/backup-disk/6dainas`
2. In `.env`, set `COMPOSE_FILE` and `BACKUP_DISK` as described there. Then `docker compose up -d`.
3. In the browser: Administration, Backup, "Disk and recovery key". Choose the disk, make the recovery key, set the time.

**S3 storage instead of a disk.** At a provider, or on another machine that speaks S3.

1. There, make a bucket, and a key that may list, read, write and delete in this bucket only. On Amazon also: list and abort uploads in parts, so that the rest of broken uploads is tidied up.
2. In `.env`, set the lines that begin with `BACKUP_S3_`. Leave `BACKUP_DISK` out. Then `docker compose up -d`.
3. Go on with step 3 above. The server first writes, reads and deletes a small file there.

| | |
|---|---|
| Address | Only the service, for example `https://s3.eu-central-1.amazonaws.com`. The bucket has its own line |
| A machine in your own network | Name its host in `ALLOWED_PRIVATE_HOSTS`. Only then plain `http://` is allowed too |
| What the provider sees | How many files there are, how large, and when they came. No names, no content, no people: everything is encrypted before it is sent |
| Who has the key of the storage | It lies in `.env` on this server. Somebody who takes over the server can delete the backups with it. Versions of the bucket help against that, if your provider offers them and this key may not delete them |
| Versions | Some providers keep what was deleted as an old version, and charge for it. Let the provider tidy those up after some time |
| Cost | Once a week the newest backup is read completely, and once a month again for the restore test. Some providers charge for this |
| Time | The first backup of very many small files takes long: each is sent by itself |
| If the line breaks | The server tries again, with files for about 20 minutes. Then this backup fails, and the next one goes on. Nothing is removed or called damaged because the storage does not answer |
| From a disk to S3, or back | Change `.env`, then choose the new place on the page. Backups start anew there. The old ones stay where they are |
| The old machine is gone | With the tick on the page, the new server goes on in the same folder. If the old one still runs, it stops making backups and says so |

One place at a time: a disk or S3, not both.

**Write the recovery key down and keep it away from the server.** It is shown once. Without it nobody can read the backups, and nobody can help you.

From then on a backup runs every day. The newest of the last 7 days, 4 weeks and 12 months stay. Once a week every file of the newest one is read again and compared. If a backup fails, or none succeeded for two days, administrators see it on the home page and get a mail, if mail is set up.

Once a month the newest backup is restored completely into a copy and deleted again, to prove that it works. This also reads every file on the server; damaged ones are repaired from the backup.

**More than 5 GB.** The server takes more only while people can rely on the backup: it is turned on for every day, one was finished in the last 72 hours, and one from this backup disk or storage was restored completely as a test. The first test runs by itself after the first backup with files. If none succeeds for 72 hours, the server refuses new files and new versions until one does. Everything that is there can still be opened, renamed and deleted. Up to 10 files that the server itself cannot read do not count against a backup; the audit log and the mail name them, and uploading the same file again repairs it. After a restore onto a new machine, set up the backup there first. The backup disk needs at least as much room as your files, better twice as much. A folder on the same disk does not protect you if that disk fails.

**Going back to an earlier state.** For example after many files were deleted or overwritten by mistake. In Administration, Backup, press "Restore" beside a backup. It is restored into a separate copy while everybody goes on working. You then see what would be gone and what comes back. Tell the people concerned. Only when you type the name of the server does the copy replace it. People, passwords and rights stay as they are now; only files go back, and everybody signs in again. The state before is kept until you delete it, and can be put back. It needs space until then.

**This machine is lost.** On another one: install as above, connect the backup disk and name it in `.env`, or name the S3 storage there as before, start the server. On its first page choose "Restore from a backup instead". You need the setup code of the new machine and the recovery key. Until you have looked at who may still have access and opened the server, nobody can sign in: somebody whose rights were taken away after the backup would otherwise be back. All devices have to be connected again.

Then choose the backup disk on the new machine as well. Tick "The old machine is gone for good" only if that is true. **Try the whole way once on a spare machine before you need it:** without that tick, the original and the copy do not disturb each other.

If the disk was unplugged and connected again, run `docker compose up -d --force-recreate worker`.

The same without a browser:

```bash
docker compose exec worker node apps/api/dist/backup.js create
docker compose exec worker node apps/api/dist/backup.js check            # reads and compares every file again
docker compose exec worker node apps/api/dist/backup.js                  # shows all commands

docker compose up -d --wait postgres                                     # on a new machine, before the first start
docker compose run --rm --no-deps worker node apps/api/dist/backup.js restore
docker compose up -d
docker compose exec api node apps/api/dist/maintenance.js open-server    # who has access; then with your administrator
```

## Copy everything

Before an update, or without a backup disk: with the server stopped, you can copy both volumes by hand into the current folder:

```bash
docker compose down
docker run --rm -v dainas-cloud_dainas_database:/v:ro -v "$PWD":/copy postgres:17-alpine tar czf /copy/database.tar.gz -C /v .
docker run --rm -v dainas-cloud_dainas_files:/v:ro -v "$PWD":/copy postgres:17-alpine tar czf /copy/files.tar.gz -C /v .
docker compose up -d
```

To put them back, replace both volumes. **What is in them now is gone after the second line.**

```bash
docker compose down
docker volume rm dainas-cloud_dainas_database dainas-cloud_dainas_files
docker compose create        # new, empty volumes
docker run --rm -v dainas-cloud_dainas_database:/v -v "$PWD":/copy postgres:17-alpine tar xzf /copy/database.tar.gz -C /v
docker run --rm -v dainas-cloud_dainas_files:/v -v "$PWD":/copy postgres:17-alpine tar xzf /copy/files.tar.gz -C /v
docker compose up -d
```

Never unpack a copy into a volume that still holds something: old and new files would mix.

## Update

1. Copy everything, as above.
2. Get the new version of this folder and keep your `.env`.
3. Run `docker compose build --pull`, then `docker compose up -d`.

From 0.3.0 or 0.2.0 nothing in `.env` has to change. People and devices stay signed in. There is one more container afterwards, `services`. Coming from 0.2.0, set up the [backup](#backup) afterwards.

**With 0.4.0 some names change.** Where Windows takes two names in one folder for the same, such as `a.txt` and `a.txt.`, the younger one gets a number. Going back brings the old names back.

A database of version 0.1 cannot be used; start with empty volumes.

## Go back after an update

Before the database changes, the server writes a copy of it to `before-upgrades` in the volume `dainas_files`; `docker compose logs api` names the file. If the update stopped half way, `.pending` is added to its name. **Going back loses everything that was changed since the update,** also calendars, contacts, boards, messages and connected mailboxes, which 0.3.0 does not have. It works only if no file was deleted for good since. If you copied both volumes, putting those copies back is simpler and complete.

**First look at `.env`.** An older version does not know what was added since. Going back to 0.3.0, take `office.yml` and `calls.yml` out of `COMPOSE_FILE`; backups to S3 storage are not made by 0.3.0. Going back to 0.2.0, put a `#` before `COMPOSE_FILE` and `BACKUP_DISK`, if you have set up the backup. With a fixed network range, keep `COMPOSE_FILE=docker-compose.yml:infrastructure/docker/subnet.yml`. Run the lines one after the other, and go on only when each has worked.

```bash
docker compose down
# now put the older version of this folder in place, with your .env, as described above
docker compose build && docker volume rm dainas-cloud_dainas_database      # the database after the update is gone now
docker compose up -d --wait postgres
docker compose run --rm api node apps/api/dist/database/migrate.js restore /data/before-upgrades/<file>
docker compose up -d
```

Keep this order: a server that starts with an empty database first makes the restore impossible. Everybody has to sign in again.

## Get the files out without the server

If the server cannot run any more, but its two volumes are there, one script writes all files with their names and folders into a normal folder. It needs Docker and the image of the database, nothing else of this project. The volumes are only read. **Never use `docker compose down -v` before: it deletes them.**

```bash
docker compose down
sh scripts/get-files-out.sh /path/to/an/empty/folder
```

- Add `--trash` and `--versions` for the trash and older versions.
- Volumes with other names, or unpacked copies of them: `--files` and `--database`, each with the name of a volume or the full path of a folder.
- The disk of Docker needs room for a copy of the database. Too full? Add `--work` with an empty folder on another disk.
- "Docker does not answer"? Put `sudo` in front.
- Every file is compared with its checksum. What is missing or damaged stands in `PROBLEMS.txt`.
- Names that the other disk does not take are listed in `Under another name.txt`.
- Files whose folder is lost in the database lie in `Lost`.
- Interrupted? Start it again with the same folder. If it says that an earlier run is still going, end that one: `docker stop dainas-get-files-out`.
- Take a USB disk away only after "Done."
- The files are not encrypted there. Shares, tags and people are not part of it.

Keep a copy of the script beside your backups. The image of the database is on every machine that has run the server; a new one fetches it from the internet once. The backups themselves are encrypted and need this server: see [Backup](#backup).

## Files that the database does not know

A crash can leave a few files on the disk that belong to nothing. The server deletes them after it has found them on seven days. If there are more than 20, it deletes nothing and tells the administrators: probably the database is an older copy than the files.

- That was a mistake? Stop the server and put the right database back.
- You went back on purpose, and the newer files may go:

```bash
docker compose exec api node apps/api/dist/maintenance.js unknown-files
docker compose exec api node apps/api/dist/maintenance.js unknown-files --delete
```

## When something is wrong

| Problem | What to do |
|---|---|
| "all predefined address pools have been fully subnetted" | Many Docker projects run on this computer. In `.env`, remove the `#` before `COMPOSE_FILE` and `DOCKER_SUBNET`. If that range is in use, choose another one |
| Nothing opens | `docker compose ps` shows what is not healthy, `docker compose logs api` says why |
| "This request did not come from 6DAiNAS Cloud" | `WEB_ORIGIN` is not the address in your browser |
| Signed out again at once | Without HTTPS, set `SESSION_COOKIE_SECURE=false` |
| Slow or broken for one person | Settings, Connection check, Export |
| The only administrator is locked out | `docker compose exec api node apps/api/dist/maintenance.js reset-account <username>` prints a new password |
| `server-key` is lost for good | See below |

**`server-key` is lost for good.** First look for your copy and put it back. Without it, every second factor, the settings of the mail server and the passwords of connected mailboxes are lost; files and passwords stay. Backups stop until you make a new recovery key in Administration, Backup. Keep the old recovery key as well: it still opens the backups made before, which the server then neither checks nor removes:

```bash
docker compose stop api
docker compose run --rm api node apps/api/dist/maintenance.js new-server-key
docker compose up -d
```
