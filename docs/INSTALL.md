# Install and look after 6DAiNAS Cloud 0.2.0

**A test version. Use test files only:** there is no backup yet, and the server stores at most 5 GB.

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

## Reach it from other devices

Set `WEB_ORIGIN` in `.env` to exactly the address that people type, then run `docker compose up -d`. Links in mails and passkeys use this address.

**With a name and HTTPS (recommended).** Put a web server with a certificate in front. With Caddy, this is all it needs:

```
cloud.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

```
WEB_ORIGIN=https://cloud.example.com
TRUST_PROXY_HOPS=2
```

A tunnel works the same way: it ends at `http://127.0.0.1:8080`, and brings name and certificate.

**In the home network without HTTPS.** Passwords and files then travel unencrypted, and passkeys do not work:

```
WEB_BIND=0.0.0.0
WEB_ORIGIN=http://192.168.1.20:8080
SESSION_COOKIE_SECURE=false
```

## Mail

Administration, Outgoing mail. It is used only after you entered the code from a test message. If the mail server is in your own network, name it in `.env`: `ALLOWED_PRIVATE_HOSTS=mail.home.lan`.

## Where the data is

| Volume | Contents |
|---|---|
| `dainas_files` | All files, and `server-key`, which encrypts stored secrets |
| `dainas_database` | Accounts, names, versions, workspaces |

Docker shows them as `dainas-cloud_dainas_files` and `dainas-cloud_dainas_database`. Both belong together. With a mixed pair, or without `server-key`, the server refuses to start instead of guessing. `docker compose down` keeps both volumes. **`docker compose down -v` deletes everything.**

## Update

```bash
docker compose up -d --build
```

Before the database changes, the server writes a copy to `before-upgrades` in `dainas_files`. It holds no files and is no backup. A database of version 0.1 cannot be used; start with empty volumes.

To go back, start the older version with an empty database volume and the same `dainas_files`, then restore the copy as described in the [README](../README.md).

## When something is wrong

| Problem | What to do |
|---|---|
| "all predefined address pools have been fully subnetted" | Many Docker projects run on this computer. In `.env`, remove the `#` before `COMPOSE_FILE` and `DOCKER_SUBNET`. If that range is in use, choose another one |
| Nothing opens | `docker compose ps` shows what is not healthy, `docker compose logs api` says why |
| "This request did not come from 6DAiNAS Cloud" | `WEB_ORIGIN` is not the address in your browser |
| Signed out again at once | Without HTTPS, set `SESSION_COOKIE_SECURE=false` |
| Slow or broken for one person | Settings, Connection check, Export |
| The only administrator is locked out | `docker compose exec api node apps/api/dist/maintenance.js reset-account <username>` prints a new password |
| `server-key` is lost for good | `docker compose exec api node apps/api/dist/maintenance.js` explains `new-server-key` |
