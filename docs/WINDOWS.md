# The app for Windows

6DAiNAS Cloud keeps folders on a computer with Windows in step with your own server. **A test version: keep another copy of your files.** What the app does is in the [guide of the app](DESKTOP.md), and what is sent and what is not in the [guide of the sync program](SYNC.md).

| | |
|---|---|
| Needs | Windows 10 or 11 with 64 bits (x86), or Windows 11 on ARM (not tried), and WebView2 from Microsoft. Windows 11 has it. If it is missing, the installer offers its download |
| Installs into | `%LOCALAPPDATA%\Programs\6DAiNAS Cloud`, only for you, without an administrator |
| Settings | `%APPDATA%\com.sixdainas.cloud` |
| The key of this computer | In the Credential Manager of Windows, below "Windows Credentials" |

## Installing

Nothing is published yet, so the installer has to be built, see below. Start `6dainas-cloud_…_x86_64_setup.exe`. The file is **not signed yet**: Windows warns before it starts it, and it should, because it cannot know who made it. Compare the file with `SHA256SUMS` first:

```powershell
Get-FileHash .\6dainas-cloud_0.4.0-dev_x86_64_setup.exe
```

| Without questions | |
|---|---|
| Install or update | `6dainas-cloud_…_setup.exe /S` |
| Remove | `"%LOCALAPPDATA%\Programs\6DAiNAS Cloud\uninstall.exe" /S` |

The installer, not the remover, says how it went:

| Ends with | Means |
|---|---|
| 0 | Done |
| 3 | The app or `dainas-sync` still runs. Nothing was replaced. End it and try again |
| 4 | This Windows does not fit |
| 5 | Not everything could be written, for example because the disk is full. The old version is still there. Try again |

The remover goes on by itself after it has answered. It is done when the folder is gone. It removes nothing while `dainas-sync` runs.

An update is the same as installing again. A running app is asked to end first; after a quiet update it is started again. The app does not look for updates by itself.

**Removing** leaves your synced files, the settings and the key. To take back the access to the server as well, sign out in the app first, or remove the computer in the browser: Settings, Security and devices.

If a folder has files that are online only (next part), sign out or turn that off **before** you remove the app. Without the app their names stay, but nothing can open them.

## Files that come only when you open them

Every file is shown with its name and size, but its content stays on the server until a program opens it. So a small disk can show a large cloud. Turn it on for each folder: *Synced folders*, "Download files only when I open them", or in the terminal:

```powershell
dainas-sync on-demand C:\Users\you\6DAiNAS --on
dainas-sync free C:\Users\you\6DAiNAS\Photos   # while nothing else keeps the folder in step
```

| | |
|---|---|
| What is on this computer already | Stays, and newer versions of it come at once. Only files that arrive afterwards are online only |
| Opening a file | The program waits until the whole file is here and its checksum was compared. Then the file stays |
| No connection, or the app does not run | The program gets an error at once. What was opened before can be used |
| A file changes on the server while it is online only | The new one is shown. For some seconds opening it can give an error |
| Renaming, moving, deleting | Works without fetching anything. Deleting moves it to the trash **on the server**, as with every synced file. Nothing of it is in `.dainas-sync\trash`, because it was never here |
| "Free up space" | In the menu of the Explorer and under *Files* in the app. The server is asked first, and the content goes from this computer only if the server has the same. Changes that were not sent stay |
| Copying a folder, searching in contents, backup programs | They open files, so they fetch them |
| A paused app | Files can still be opened |
| Space | While a file comes it is here twice for a moment. A file that does not fit twice cannot be opened |
| Metered networks | Opening a file fetches it, also a large one |
| Turning it off | Everything is fetched |
| Signing out | Names of files that are online only go from this computer. They stay on the server |
| If the sharing of a folder, or your access, ends | Files that are online only cannot be opened any more |
| Needs | A disk with NTFS, and no OneDrive or similar around the folder. The app refuses a folder that belongs to another such program |

## The icon beside the clock

Windows hides new icons behind the small arrow. Drag it out if you want to see it always. A click opens the window, the other mouse button the menu. Closing the window does not end the app; *Quit* in the menu does.

## In the terminal

`dainas-sync.exe` lies in the same folder and does the same without a window, see its [guide](SYNC.md).

## Building

On Windows with Rust, Node.js 22, Python 3 and NSIS 3:

```powershell
npm ci
npm run build:packages
npm run build:desktop
node scripts/make-windows-installer.mjs out
```

`.github/workflows/windows.yml` does the same and tries the result. The installer is kept there for 14 days.

## Not there yet

- A signature. A certificate for programs costs money every year and is bound to a person or company, so the owner decides
- A sign of this app beside the files in the Explorer (the [menu](FILE-MANAGERS.md) is there), and "Always keep on this device" for files that are online only
- A program made for ARM processors
