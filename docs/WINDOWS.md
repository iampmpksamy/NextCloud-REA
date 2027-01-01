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
- A sign beside the files in the Explorer (the [menu](FILE-MANAGERS.md) is there), and files that are fetched only when they are opened
- A program made for ARM processors
