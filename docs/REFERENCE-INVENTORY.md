# Reference Inventory — 6DAiNAS Cloud (Project NextCloud (REA))

**Milestone:** M01 (`v0.1.0`)
**Inspection mode:** Read-only static inspection (file hashing, archive directory reading, Authenticode signature checks, PE VersionInfo, Debian `control.tar.xz` reading, macOS XAR TOC reading). **No unknown binaries or installers were executed on the host.**
**Source directory:** `Z:\NextCloud (REA)\reference` (preserved untouched outside the Git repository)

## 1. Summary by Category

| Category | Present Locally? | Count | Notes |
|---|---:|---:|---|
| Reference documentation & prompts | Yes | 1 | `ChatGPT - Chat & Prompt.MD` |
| Nextcloud Server archive & web installer | Yes | 2 | `latest.zip` (Nextcloud 35.0.3), `setup-nextcloud.php` |
| Windows Desktop installers (`.msi` / `.exe`) | Yes | 3 | Nextcloud Files MSI, Nextcloud Talk MSI, Nextcloud Office EXE |
| Linux Desktop packages (`.AppImage` / `.flatpak` / `.deb`) | Yes | 3 | Nextcloud Files AppImage, Nextcloud Talk Flatpak, Nextcloud Office DEB |
| macOS Desktop packages (`.pkg` / `.dmg`) | Yes | 3 | Nextcloud Files PKG, Nextcloud Talk DMG, Nextcloud Office DMG |
| Reference videos | **No** | 0 | None present in `Z:\NextCloud (REA)\reference` |
| Reference screenshots | **No** | 0 | None present in `Z:\NextCloud (REA)\reference` (only Craft Anything capture of `github.com/pmpksamy/NextCloud-REA` exists in `capture/`) |
| Android APK files | **No** | 0 | None present in `Z:\NextCloud (REA)\reference` |

## 2. Complete Local File Inventory

| Relative Path (`reference/`) | Size (Bytes) | SHA-256 | Magic / Format | Version / Signing / Provenance |
|---|---:|---|---|---|
| `ChatGPT - Chat & Prompt/ChatGPT - Chat & Prompt.MD` | 71,002 | `691c94bc373b8e86b0a2f7708d2aebff4efa0f76bc8d6d7043a06f1bba7ae6bc` | UTF-8 Markdown | User-authored project planning & Milestone 01 prompt specification |
| `NextCloud Server/latest.zip` | 296,395,312 | `d4c926f3523fb3ef9bb89ee78111d5305ffa400d03b346c2a7b0308f7db1e222` | ZIP (`504b0304`), 31,995 entries | Nextcloud Server `35.0.3` (`35.0.3.2`), build `2026-11-12T14:11:48+00:00` (`7764ef4927e5f85071e495ce7602ccd247bb6b30`), PHP `^8.3`, AGPL-3.0 |
| `NextCloud Server/setup-nextcloud.php` | 158,285 | `bc841ef31635f013e2b54e335c405d4a99beab587e42f141697346aa67020459` | PHP source (`<?php`) | Nextcloud Web Setup Wizard (`NC_VERSION = 'latest'`), AGPL-3.0-or-later |
| `NextCloud Files/Nextcloud-35.0.3-x64.msi` | 62,775,296 | `09dbaecd4585078f33cbcd62482fc244d2146a92aeef2f3324a68478b12685d2` | OLE Compound / WiX MSI (`d0cf11e0`) | Authenticode Valid: `CN=Nextcloud GmbH`; internal version `35.0.3.20261104` / `35.0.3.1048020575` |
| `NextCloud Files/Nextcloud-35.0.3-x86_64.AppImage` | 63,248,888 | `334e83b145c991ae80ec9db9483334066d2562335e2191362824ccd10aa16e54` | ELF64 AppImage type 2 (`7f454c4602010100414902`) | Nextcloud Desktop Client `35.0.3` x86_64 Linux |
| `NextCloud Files/Nextcloud-35.0.3.pkg` | 156,001,040 | `8d555eb26caf2868d815ad5ba336ac58619a0dad77c8c8a5bbff5412804710f8` | XAR macOS installer (`xar!`) | Signed `Developer ID Installer: Nextcloud GmbH (NKUJUXUJ3B)`, created `2026-11-04T15:13:18` |
| `NextCloud Talk/Nextcloud.Talk-windows-x64.msi` | 189,612,032 | `93d3577cd8eb16759c5efc55c359d35e1ebd371cf65179714ff405c2050320ac` | OLE Compound / WiX MSI (`d0cf11e0`) | Authenticode Valid: `CN=Nextcloud GmbH`; Issuer `Sectigo Public Code Signing CA R36` |
| `NextCloud Talk/Nextcloud.Talk-linux-x64.flatpak` | 116,408,416 | `25a59c444629b248b8a2dff07db8909ba1c983e887e43f1ae6277a7e82ef5024` | Flatpak bundle (`flatpak`) | `app/com.nextcloud.talk/x86_64/stable`, Electron `org.electronjs.Electron2.BaseApp/x86_64/25.08`, command `electron-wrapper` |
| `NextCloud Talk/Nextcloud.Talk-macos-universal.dmg` | 260,602,637 | `5fc9cda53ed7d3a94cc1d9efe4ee11505a81c776be1bb4e34062e70781613aa3` | Zlib-compressed DMG (`78da`) | Nextcloud Talk Desktop universal macOS disk image |
| `NextCloud  Office/Nextcloud-Office-DesktopEditors-latest-windows-x64.exe` | 457,232,112 | `ef31274d6f488f55d81994196dfd31d0d42b50ab897f3fa86334eec7bc335c27` | PE32+ executable (`4d5a`) | Authenticode Valid: `CN=Nextcloud GmbH`; VersionInfo: `Nextcloud Office` `9.3.8.0`, `© Ascensio System SIA, Euro-Office contributors, Nextcloud GmbH. Licensed under AGPL-3.0` |
| `NextCloud  Office/Nextcloud-Office-DesktopEditors-latest-linux-x64.deb` | 329,140,924 | `4d24d9772260757a50266385d760deefe804a915a94b3a79987ae390fca37a51` | Debian `ar` archive (`!<arch>`) | Package `nextcloud-office-nextcloudoffice` `9.3.8-0` (`amd64`), Maintainer `Nextcloud GmbH` |
| `NextCloud  Office/Nextcloud-Office-DesktopEditors-latest-macos-arm64.dmg` | 737,114,363 | `93845ab6af8873c187d23ba4a277df25bfd70cc6824936e6a817060044651fd3` | Zlib-compressed DMG (`78da`) | Nextcloud Office Desktop Editors macOS arm64 disk image |

*(Note: Directory `NextCloud  Office` contains a double space in the source folder name.)*

## 3. Upstream Reference Repositories Inspected (via GitHub API)

| Repository | Primary Language | Observed License (SPDX) | Default Branch | Last Pushed (UTC) |
|---|---|---|---|---|
| `nextcloud/all-in-one` | PHP | `AGPL-3.0` | `main` | `2026-11-27T12:08:06Z` |
| `nextcloud/server` | PHP | `AGPL-3.0` | `master` | `2026-11-28T03:35:38Z` |
| `nextcloud/desktop` | C++ | `GPL-2.0` | `master` | `2026-11-28T03:31:21Z` |
| `nextcloud/talk-desktop` | JavaScript | `AGPL-3.0` | `main` | `2026-11-28T03:30:59Z` |
| `nextcloud/android` | Kotlin | `GPL-2.0` | `master` | `2026-11-28T03:33:22Z` |
| `nextcloud/ios` | Swift | `GPL-3.0` | `master` | `2026-11-28T03:21:40Z` |
| `storytold/craft-anything` | Rust | `Apache-2.0` | `main` | `2026-11-28T01:34:58Z` |

## 4. Bundled Nextcloud Server Apps Observed in `latest.zip` (`35.0.3`)

58 core/shipped applications exist inside `nextcloud/apps/`:
`activity`, `admin_audit`, `app_api`, `appstore`, `bruteforcesettings`, `circles`, `cloud_federation_api`, `comments`, `contactsinteraction`, `dashboard`, `dav`, `encryption`, `federatedfilesharing`, `federation`, `files`, `files_downloadlimit`, `files_external`, `files_lock`, `files_pdfviewer`, `files_reminders`, `files_sharing`, `files_trashbin`, `files_versions`, `firstrunwizard`, `logreader`, `lookup_server_connector`, `nextcloud_announcements`, `notifications`, `oauth2`, `office`, `password_policy`, `photos`, `privacy`, `profile`, `provisioning_api`, `recommendations`, `related_resources`, `serverinfo`, `settings`, `sharebymail`, `sharing`, `support`, `survey_client`, `suspicious_login`, `systemtags`, `text`, `theming`, `twofactor_backupcodes`, `twofactor_nextcloud_notification`, `twofactor_totp`, `updatenotification`, `user_ldap`, `user_status`, `viewer`, `weather_status`, `webhook_listeners`, `workflowengine`.

## 5. Production Reference Instance Policy

- Target URL noted by user: `https://globalconnect.6dainas.cloud/`
- Status in Milestone 01 discovery: **Not probed or modified**, preserving strict production isolation (Section 7 of Milestone 01 specification). Connecting to it remains an explicit, opt-in user-controlled action in the 6DAiNAS Cloud UI.
