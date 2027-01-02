# Packages for Linux

For the owner of the project, and for everybody who builds the packages. **Nothing is published yet.** Before that, the owner has to agree to ADR-024. To the five libraries under the MPL-2.0 the owner agreed on 2 January 2027, for all packages, see [LICENSE-AUDIT.md](LICENSE-AUDIT.md). Beside each download stands a link to the source of exactly that version (`scripts/release-sources.mjs`).

| Package | What is in it | For |
|---|---|---|
| `6dainas-cloud` | [The app](DESKTOP.md) with a window and an icon | Computers with a desktop |
| `6dainas-cloud-file-managers` | [Signs and a menu](FILE-MANAGERS.md) for Nautilus and Dolphin. The plugins for KDE 6 are built in a second container, with Debian 13 | Beside the app, in whatever package that is |
| `dainas-sync` | [The program for the terminal](SYNC.md) | Computers without one, also servers |

All come as `.deb` for Debian and Ubuntu, and as `.rpm` for Fedora and openSUSE, for x86-64 processors. The app also comes as a Flatpak and as an AppImage for any Linux, see below. The `.deb` and `.rpm` need glibc 2.34 and WebKitGTK 4.1; what they were tried on is listed at the end.

## Building

You need Docker and Node.js.

```bash
npm ci && npm run build:packages && npm run build:desktop
node scripts/make-linux-packages.mjs out/linux
```

The first time takes about ten minutes. The programs are built in a container with Ubuntu 22.04, so that they also run on older systems. Each package brings the licence texts of all libraries inside it.

The libraries in the AppImage come from the image in which it is built. For a release, begin with a new one, so that they are up to date: `docker image rm dainas-linux dainas-kde6 && docker builder prune`.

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

## The AppImage

One file with everything in it, also GTK and WebKit. Make it executable and start it. It needs a desktop with glibc 2.35 or newer, OpenGL and `fusermount3` or `fusermount`. Without the last one, take it apart in a folder of your own with `--appimage-extract`, and start `squashfs-root/AppRun`. Do not use `--appimage-extract-and-run` on a computer with several people: it goes by way of `/tmp`, where others could put something in between.

| Topic | How it is |
|---|---|
| Updates | It does **not** update itself, and neither do the libraries in it. Where there is a choice, take another package |
| Is it ours? | `gpg --verify 6dainas-cloud_….AppImage.asc`, with the key from `6dainas.asc` |
| The keyring | As with the other packages, it uses `secret-tool` of the system (`libsecret-tools`, `libsecret`) |
| Writing Tamil and other scripts | On Wayland with the keyboard of the desktop. On X11 only over XIM; the parts for IBus and Fcitx are not in it |

Most of the libraries are under the LGPL. The owner agreed to it on 31 December 2026. What is in it, with versions and licences, is inside under `usr/share/doc/6dainas-cloud` (`BUNDLED.txt`, `ubuntu`). Whoever gives the AppImage to others also has to offer the sources. Fetch them on the day on which it is built, because Ubuntu only keeps the newest ones there, about 400 MB. `make-linux-repo.mjs` refuses an AppImage without them:

```bash
node scripts/get-appimage-sources.mjs out/linux/6dainas-cloud_*.AppImage out/linux/sources
```

## What is checked

`node tests/stack/linux-packages.mjs <packages> <programs> [jammy | ubuntu | debian | fedora | flatpak | appimage]` does it in fresh containers:

| Check | Ubuntu 22.04 and 24.04, Debian 13 | Fedora 43 |
|---|---|---|
| Install both from the signed folder, with every library | Yes | Yes, with `FEDORA_MIRRORS=1` |
| Update to a newer version | Yes | Yes |
| Refuse a list signed by somebody else, a changed list, a changed package | Yes | Yes |
| Remove: nothing is left in `/usr` and `/etc` | Yes | Yes |

For the Flatpak (`flatpak`, on Ubuntu 24.04): installed from the signed folder, updated, and a list signed by somebody else, a changed list and a changed version are refused. It is not started there, because the runtime is a gigabyte. By hand, on 31 December 2026: the tests of the window pass with the Flatpak, and a key that it keeps is in the real keyring.

For the AppImage (`appimage`, on Ubuntu 24.04 and Debian 13, with `FEDORA_MIRRORS=1` also Fedora 43): it opens its window where neither GTK nor WebKit is installed, and its signature is checked. By hand, on 31 December 2026: the tests of the window pass with it on Ubuntu 24.04, and the sources of all its packages were fetched.

The program from the package also passes the tests of the window (`npm run test:window` with `DAINAS_DESKTOP`) on Ubuntu 24.04.

**Not tried:** a real computer with its own desktop, and openSUSE. A web server that keeps giving out an old folder is not noticed.
