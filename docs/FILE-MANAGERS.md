# 6DAiNAS Cloud in your file manager

Status: a test version, part of milestone 04.

In your synced folders, files and folders carry a sign, and their menu has an entry **6DAiNAS Cloud**.

| Entry | What it does |
|---|---|
| Share (in web) | Opens the web app with the share dialog of this item |
| Copy link | Copies the address of the item. It opens only for people who have access already. To let others in, share it |
| Versions (in web) | Opens the web app with the older versions of this file |
| Open on the web | Opens the item, or its folder, in the web app |
| Free up space | Only on Windows, in folders whose files come [when they are opened](WINDOWS.md#files-that-come-only-when-you-open-them): takes the content from this computer, and leaves the name |

The app window offers the same under **Files**, with the button at the end of each row.

| Sign | Means |
|---|---|
| Green, a tick | Synced: at the last contact the server had the same |
| Blue, arrows | On its way, or waiting |
| Brown, an exclamation mark | There are two versions of this file. Open the app to choose |
| None | The app does not run, it cannot say, or this is never synced: links, other disks, files that programs make for themselves. A folder has no tick while the server cannot be reached, or while the app asks whether many deletions were on purpose. A file keeps the tick of the last contact |

## Where it works

| File manager | Signs | Menu | What you need |
|---|---|---|---|
| Nautilus (GNOME) | Yes | Yes | The package `6dainas-cloud-file-managers`, and `python3-nautilus` (Fedora: `nautilus-python`) |
| Dolphin (KDE 5 and 6) | Yes | Yes | The package `6dainas-cloud-file-managers`. For KDE 6: Qt 6.8 or newer |
| Windows Explorer | No | Yes | Nothing. In Windows 11 the entry is under "Show more options" |
| Others | No | No | Use the app window |

The app itself may be installed in any way, also as a Flatpak or AppImage. Close the file manager once after installing: `nautilus -q`, or sign out and in.

Not there: signs in the Explorer, and a place in the first menu of Windows 11. That menu only takes programs with a signed package.

## Tried

Nautilus 46 and Dolphin 23.08 on Ubuntu 24.04, and Dolphin of Debian 13 (KDE 6), each with the real program on a screen that nobody sees: the signs appear, change and go back by themselves, each entry of the menu does what it says, and without the app both disappear. Not tried: a desktop that a person uses, Wayland, and Nautilus 42.

```bash
# Needs the programs named in tests/window/file-managers.test.ts
cmake -S apps/desktop/file-managers/dolphin -B build/dolphin -DKF=5 && cmake --build build/dolphin
DOLPHIN_PLUGINS=$PWD/build/dolphin npx vitest run tests/window/file-managers.test.ts
```

## How they talk

The app listens on `$XDG_RUNTIME_DIR/app/com.sixdainas.cloud/files.sock`, which only the same person can reach. Each message is one line of JSON.

| Who | Message | Means |
|---|---|---|
| App | `{"roots": ["/home/tom/6DAiNAS"]}` | The synced folders. Comes first, and again at most once a second when something changed: ask again for what you show |
| File manager | `{"n": 1, "look": ["/home/tom/6DAiNAS/a.txt"]}` | How do these stand? |
| App | `{"n": 1, "states": ["same"]}` | `same`, `passing`, `waits`, `two`, or `null` |
| File manager | `{"n": 1, "folder": "/home/tom/6DAiNAS"}` | The same for everything in this folder, at most 5,000 names. The states come by name: `{"a.txt": "same"}` |
| File manager | `{"n": 2, "do": "share", "path": "…"}` | `share`, `versions`, `open`: the app opens the page. `link`: it answers with the address |
| App | `{"n": 2, "done": true}`, `{"n": 2, "link": "…"}` or `{"n": 2, "error": "…"}` | After an error the app also shows a message |

It never hands out keys or content, and it changes nothing. A link contains the address of the server and the ID of the item. Somebody who sends something else gets an error; somebody who does not read the answers for two seconds is cut off.

If the home folder is a link, as on systems where `/home` leads to `/var/home`, both addresses count. Folders that you open through another link have no signs.

In Windows the app writes its entry into the registry of the person (`Software\Classes\AllFileSystemObjects\shell\6DAiNASCloud`), limited to the synced folders. The entry starts the app with `--item share <path>`, which goes to the one that is running. Signing out and the uninstaller take it away.
