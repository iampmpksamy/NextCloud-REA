# Sync program for Linux

`dainas-sync` keeps one folder on your computer in step with your files on the server, in both directions. It has no window yet.

> **A test version, not released.** Try it with copies of files, not with the only ones you have.

## Build it

No package is published yet, see [LINUX-PACKAGES.md](LINUX-PACKAGES.md). To build the program alone you need Rust and a C compiler:

```bash
cargo build --release --locked --manifest-path crates/Cargo.toml
crates/target/release/dainas-sync        # shows all commands
```

## Connect a folder

```bash
mkdir ~/6DAiNAS
dainas-sync connect https://cloud.example.com ~/6DAiNAS
```

The program shows an address and a code. Open the address, sign in, compare the code, and approve. The folder may have files in it already: equal ones are recognised, and where two differ, both stay.

- Another folder for a workspace: `--workspace "Name of the workspace"`
- Another folder for something that was shared with you: `--shared "Name of the folder"`, see below
- A server at home without HTTPS: `--plain-http`. Everybody in that network could read along.
- Signed out, or the folder was moved? The same command connects it again with a new key.
- A connected folder cannot lie inside another one.
- The key of this device lies in the keyring of your desktop. On a computer without one, `--token-stdin` prints it once, and you keep it yourself.

## Keep it in step

```bash
dainas-sync run ~/6DAiNAS
dainas-sync status ~/6DAiNAS
```

Changes here are noticed at once, changes on the server within 10 seconds. After an interruption of any kind, start it again: it goes on.

To start it with your sign-in to this computer (systemd, without rights of an administrator):

```bash
dainas-sync autostart ~/6DAiNAS          # and --off to end that
```

## Not everything has to be here

```bash
dainas-sync choose ~/6DAiNAS                            # shows all folders
dainas-sync choose ~/6DAiNAS --leave-out "Photos/2019"
dainas-sync choose ~/6DAiNAS --take-in "Photos/2019"
```

A folder that is left out stays on the server and on your other devices. Only the copy on this computer goes, after everything in it has been sent. Files that are never sent, such as `film.part`, go to the trash of the folder with it; `choose` says so before. In a folder that was shared with you for viewing, move your own files out first: they cannot be sent. You can choose before the first `run` too: then it is never fetched. The choice belongs to the folder and not to its name, so it stays when somebody renames or moves it.

On a slow line, `run` can leave room for others: `--upload-limit 500` sends no more than 500 KB in a second.

## What it does when both sides have changed something

| What happened | What you get |
|---|---|
| Two computers changed the same file | Both versions. The one that reached the server first keeps the name, the other is called `name (conflicted copy <computer> <date>)` |
| One deleted a file, the other changed it | The changed file |
| Both moved the same thing | It lies where it is on the server |
| A file is still being written | It waits until the file rests for two seconds |
| Your folder or its disk is away | The program stops. Nothing is deleted on the server |
| More than half of all files are missing here | It asks first. `--allow-deletes`: yes, delete them. `--bring-back`: fetch them again |
| The server went back to a backup | Everything is compared again. Nothing is deleted on your computer |

Where both versions were kept, the browser shows "Compare" beside the file. There you choose one of them or keep both; the one you do not choose stays as an older version for 90 days.

Deleted and replaced files lie in `.dainas-sync/trash` inside the folder for 30 days. On the server they lie in the trash for 30 days as well, and older versions for 90. `.dainas-sync` belongs to the program: do not change anything else in it.

On Windows, files can also come only when you open them: see the [guide for Windows](WINDOWS.md#files-that-come-only-when-you-open-them).

## Folders that others have shared with you

```bash
mkdir ~/Garden
dainas-sync connect https://cloud.example.com ~/Garden --shared "Garden"
```

If two people have shared a folder with the same name, add `--by "Name of the person"`. Each shared folder is connected by itself, with a folder of its own on your computer. A single shared file cannot be connected.

**If you may edit it,** everything works as with your own files.

**If you may only view it,** nothing is sent to the server:

| What you do here | What happens |
|---|---|
| Change a file, or put a new one in | It stays on this computer, and the program tells you that nobody else has it |
| Change a file that its owner changes later | Both stay. Yours is called `(conflicted copy …)` |
| Move, rename or delete something | It comes back to its place |

If the owner allows editing later, your changes and new files are sent, within a minute or so. What you had moved, renamed or deleted before that still comes back to its place first, and nothing is deleted for the others. If the sharing ends, the program stops and all files stay on your computer as they are. What had not been sent is then only there. The owner of the project decided on 28 December 2026 that it stays like this.

## What stays on your computer

- Links, devices, and other disks that are connected inside the folder
- Files that programs make for themselves, such as `~$letter.docx`, `*.tmp`, `*.part` and `.DS_Store`
- A second file whose name differs only in capital letters, or in dots or spaces at the end: Windows takes both for one ([ADR-024](adr/ADR-024-names-that-fit-every-system.md))
- Names with `\` or control characters

The program names everything else that it could not send. `--verbose` shows every step.

## Not there yet

- All shared folders in one place. Each has to be connected by itself
- Rights to execute a file, and other owners and rights, are not carried over
- One file is sent after the other. Very many small files take a while the first time, about 20 in a second
