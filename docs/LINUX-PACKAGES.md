# Packages for Linux

For the owner of the project, and for everybody who builds the packages. **Nothing is published yet.** Before that, the owner has to agree to ADR-024 and to the libraries under the MPL-2.0, see [LICENSE-AUDIT.md](LICENSE-AUDIT.md).

| Package | What is in it | For |
|---|---|---|
| `6dainas-cloud` | [The app](DESKTOP.md) with a window and an icon | Computers with a desktop |
| `dainas-sync` | [The program for the terminal](SYNC.md) | Computers without one, also servers |

Both come as `.deb` for Debian and Ubuntu, and as `.rpm` for Fedora and openSUSE, for x86-64 processors. The app also comes as a Flatpak for any Linux, see below. The `.deb` and `.rpm` need glibc 2.34 and WebKitGTK 4.1; what they were tried on is listed at the end.

## Building

You need Docker and Node.js.

```bash
npm ci && npm run build:packages && npm run build:desktop
node scripts/make-linux-packages.mjs out/linux
```

The first time takes about ten minutes. The programs are built in a container with Ubuntu 22.04, so that they also run on older systems. Each package brings the licence texts of all libraries inside it.

## The key

Updates are signed. Whoever has the secret key can give a program to every computer that uses your packages. Make it once, on a computer that you trust, and keep a copy where no other computer reaches it:

```bash
umask 077; mkdir -p ~/6dainas-key    # outside this repository
gpg --quick-gen-key "6DAiNAS packages" rsa4096 sign never
gpg --armor --export-secret-keys "6DAiNAS packages" > ~/6dainas-key/secret.asc
```

`make-linux-repo.mjs` needs this file without a passphrase. Keep it on an encrypted disk. In this repository it is refused: while the packages are built, code of many libraries runs that can read everything here. If the key is lost, everybody has to install a new one by hand.

## The signed folder

```bash
node scripts/make-linux-repo.mjs out/linux out/repo https://packages.example.com ~/6dainas-key/secret.asc
```

Put `out/repo` on a web server at that address. For a new version, make the folder again in an empty place and replace the whole folder. The container that signs has no network, keeps the key in its memory only, and puts it into none of the files.

## Installing

Debian and Ubuntu:

```bash
sudo curl -fsS https://packages.example.com/6dainas.gpg -o /usr/share/keyrings/6dainas.gpg
sudo curl -fsS https://packages.example.com/deb/6dainas.sources -o /etc/apt/sources.list.d/6dainas.sources
sudo apt update && sudo apt install 6dainas-cloud
```

Fedora:

```bash
sudo curl -fsS https://packages.example.com/6dainas.asc -o /etc/pki/rpm-gpg/6dainas.asc
sudo curl -fsS https://packages.example.com/rpm/6dainas.repo -o /etc/yum.repos.d/6dainas.repo
sudo dnf install 6dainas-cloud
```

openSUSE, not tried yet:

```bash
sudo curl -fsS https://packages.example.com/6dainas.asc -o /etc/pki/rpm-gpg/6dainas.asc --create-dirs
sudo rpm --import /etc/pki/rpm-gpg/6dainas.asc
sudo zypper addrepo https://packages.example.com/rpm/6dainas.repo
sudo zypper install 6dainas-cloud
```

Any Linux with [Flatpak](https://flatpak.org), only the app:

```bash
flatpak install https://packages.example.com/flatpak/6dainas-cloud.flatpakref
```

Updates then come with those of the system. The app that runs goes on with the old version until you quit it; its settings say when a newer one is installed. A folder that `dainas-sync autostart` keeps in step also goes on with the old version, until you sign in again or run `systemctl --user restart 'dainas-sync-*'`.

Before you remove a package, turn the start with the sign-in off: in the settings of the app, or with `dainas-sync autostart <folder> --off`. Packages cannot see what lies in your home folder, so your files, your settings and that entry stay.

## The Flatpak

It uses GTK and WebKit from the runtime of GNOME 51, which Flatpak fetches from Flathub. A runtime gets updates for about a year; then `infrastructure/linux/flatpak.metadata` has to name a newer one.

| It may | Why |
|---|---|
| Read and change your home folder | You choose the folder that is kept in step, and the start with the sign-in needs an entry there. So this Flatpak does not protect your home from the app |
| Use the network | To reach your server |
| Reach the keyring, messages and the bar of the desktop | For the key of this computer, for messages and for the icon |

It sees nothing outside of your home, such as another disk. If you want a folder there, allow it first: `flatpak override --user --filesystem=/media/disk com.sixdainas.cloud`.

## What is checked

`node tests/stack/linux-packages.mjs <packages> <programs> [jammy | ubuntu | debian | fedora | flatpak]` does it in fresh containers:

| Check | Ubuntu 22.04 and 24.04, Debian 13 | Fedora 43 |
|---|---|---|
| Install both from the signed folder, with every library | Yes | Yes, with `FEDORA_MIRRORS=1` |
| Update to a newer version | Yes | Yes |
| Refuse a list signed by somebody else, a changed list, a changed package | Yes | Yes |
| Remove: nothing is left in `/usr` and `/etc` | Yes | Yes |

For the Flatpak (`flatpak`, on Ubuntu 24.04): installed from the signed folder, updated, and a list signed by somebody else, a changed list and a changed version are refused. It is not started there, because the runtime is a gigabyte. By hand, on 31 December 2026: the tests of the window pass with the Flatpak, and a key that it keeps is in the real keyring.

The program from the package also passes the tests of the window (`npm run test:window` with `DAINAS_DESKTOP`) on Ubuntu 24.04.

**Not tried:** a real computer with its own desktop, and openSUSE. A web server that keeps giving out an old folder is not noticed.
