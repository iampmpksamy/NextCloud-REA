# The app for Linux

A window and an icon in the bar for [the sync program](SYNC.md). A test version: keep another copy of your files. No packages are published yet; [LINUX-PACKAGES.md](LINUX-PACKAGES.md) says how to build them, and [WINDOWS.md](WINDOWS.md) what is different on Windows.

## Building it

On Ubuntu 24.04, with Node.js 22.18 or newer and Rust 1.92 or newer:

```bash
sudo apt install libwebkit2gtk-4.1-dev libsecret-tools
npm ci
npm run build:packages
npm run build:desktop
cargo build --release --manifest-path apps/desktop/shell/Cargo.toml
./apps/desktop/shell/target/release/6dainas-cloud
```

## Using it

1. Type the address of your server. The browser opens: sign in there and compare the code. The app never sees your password.
2. Choose your files, a workspace, or a folder that others have shared with you, and a folder on this computer.
3. Take the tick away from folders that you do not want here. Then "Start syncing".

| Page | What is there |
|---|---|
| Files | What lies on the server and here, and whether both are the same |
| Sync activity | What needs you, what happens now, pause |
| Synced folders | Which folders are on this computer |
| Accounts | More folders and accounts, signing out |
| Settings | Start with the sign-in to the computer, large files on metered networks, upload limit, colours, quit |

**Closing the window does not end the app.** It goes on in the background. End it with "Quit" in the menu of its icon or in Settings. GNOME shows no such icons without an extension; there you open the window again by starting the app.

**In your file manager:** Nautilus, Dolphin and the Windows Explorer can show a menu for synced files, and the first two also how each file stands. See [FILE-MANAGERS.md](FILE-MANAGERS.md). The button at the end of each row under Files offers the same.

**Only on Windows:** files can come only when you open them, see [WINDOWS.md](WINDOWS.md#files-that-come-only-when-you-open-them). Linux has nothing for it that is good enough.

**Two versions:** if a file was changed here and on the server at the same time, both are kept, and the app asks which one stays. The other one goes to the trash.

**Much is missing:** if more than ten files, and more than half of all, are gone here, nothing is deleted on the server until you say so.

**Metered networks:** if your system says that the line costs money, for example the hotspot of a phone, files over 10 MB wait in both directions until you are back on Wi-Fi or cable. Everything else goes on, and the app says how many files wait. If such a file was changed here and on the server, yours keeps its name until the other one can come; then you get both. NetworkManager or Windows decides what is metered; you can set it there for each network. Turn the waiting off in Settings.

**Upload limit:** for all folders and accounts together. Downloads have no limit.

**Messages:** once a minute the app asks for what the bell in the web app shows, such as new shares and workspaces, and tells it once. What is turned off there, under Settings, Notifications, is not told here either.

**Signing out** leaves all files where they are, except names of files that are online only. If you connect the folder again, everything is compared first and nothing is deleted.

One folder can be kept in step by this app or by `dainas-sync` in the terminal, not by both at once. The key of this computer lies in the keyring of your desktop. Without a keyring the app keeps it in its memory, and you sign in again after each restart.
