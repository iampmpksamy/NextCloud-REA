# Reference analysis

In M01-R2 the reference shows what people expect from such a product. It is no longer a server we connect to.

Sources: `docs/REFERENCE-INVENTORY.md` and `docs/REFERENCE-ANALYSIS.md`. Files were read statically. No installer or binary was executed. No Nextcloud source, icon or brand asset was copied into this design.

## Inventory

Sizes and hashes are those recorded in the inventory; they were not recomputed for this design.

| File in `reference/` | Bytes | SHA-256 |
|---|---:|---|
| `ChatGPT - Chat & Prompt/ChatGPT - Chat & Prompt.MD` | 71,002 | `691c94bc373b8e86b0a2f7708d2aebff4efa0f76bc8d6d7043a06f1bba7ae6bc` |
| `NextCloud Server/latest.zip` | 296,395,312 | `d4c926f3523fb3ef9bb89ee78111d5305ffa400d03b346c2a7b0308f7db1e222` |
| `NextCloud Server/setup-nextcloud.php` | 158,285 | `bc841ef31635f013e2b54e335c405d4a99beab587e42f141697346aa67020459` |
| `NextCloud Files/Nextcloud-35.0.3-x64.msi` | 62,775,296 | `09dbaecd4585078f33cbcd62482fc244d2146a92aeef2f3324a68478b12685d2` |
| `NextCloud Files/Nextcloud-35.0.3-x86_64.AppImage` | 63,248,888 | `334e83b145c991ae80ec9db9483334066d2562335e2191362824ccd10aa16e54` |
| `NextCloud Files/Nextcloud-35.0.3.pkg` | 156,001,040 | `8d555eb26caf2868d815ad5ba336ac58619a0dad77c8c8a5bbff5412804710f8` |
| `NextCloud Talk/Nextcloud.Talk-windows-x64.msi` | 189,612,032 | `93d3577cd8eb16759c5efc55c359d35e1ebd371cf65179714ff405c2050320ac` |
| `NextCloud Talk/Nextcloud.Talk-linux-x64.flatpak` | 116,408,416 | `25a59c444629b248b8a2dff07db8909ba1c983e887e43f1ae6277a7e82ef5024` |
| `NextCloud Talk/Nextcloud.Talk-macos-universal.dmg` | 260,602,637 | `5fc9cda53ed7d3a94cc1d9efe4ee11505a81c776be1bb4e34062e70781613aa3` |
| `NextCloud  Office/Nextcloud-Office-DesktopEditors-latest-windows-x64.exe` | 457,232,112 | `ef31274d6f488f55d81994196dfd31d0d42b50ab897f3fa86334eec7bc335c27` |
| `NextCloud  Office/Nextcloud-Office-DesktopEditors-latest-linux-x64.deb` | 329,140,924 | `4d24d9772260757a50266385d760deefe804a915a94b3a79987ae390fca37a51` |
| `NextCloud  Office/Nextcloud-Office-DesktopEditors-latest-macos-arm64.dmg` | 737,114,363 | `93845ab6af8873c187d23ba4a277df25bfd70cc6824936e6a817060044651fd3` |

No reference video, screenshot or APK exists. Licences observed upstream: server, all-in-one and talk-desktop AGPL-3.0; desktop and android GPL-2.0; ios GPL-3.0.

## Evidence classes

| Class | Meaning |
|---|---|
| OBSERVED | Read in the 35.0.3 server archive or in file metadata |
| DOCUMENTED | Stated in upstream documentation |
| INFERRED | Concluded from the above |
| UNVERIFIED | Believed, needs a test before it is built |
| UNSUPPORTED | No evidence available |

## Evidence register

| Claim | Class | Evidence |
|---|---|---|
| Discovery through `status.php` and OCS capabilities | OBSERVED | server archive |
| Login Flow v2: start, browser approval, poll (404 until granted) | OBSERVED | `ClientFlowLoginV2Controller.php` |
| App password revocation | OBSERVED | `AppPasswordController.php` |
| File listing with ETag, permissions, owner | OBSERVED | `FilesPlugin.php` |
| Trash, versions, chunked upload, tags, notifications, activity, provisioning, server info | OBSERVED | routes in the server archive |
| Share creation and unified search request formats | DOCUMENTED | developer manual |
| CalDAV and CardDAV behaviour | DOCUMENTED | developer manual |
| Talk, Mail, Notes and Boards APIs | UNVERIFIED | apps are not in the archive |
| Desktop client keeps a local journal and watches the file system | INFERRED | upstream documentation |
| Look and flow of the reference mobile apps | UNSUPPORTED | no media supplied |
| Settings of the owner's production server | UNVERIFIED | deliberately not contacted |

Per-feature parity is in [FEATURE-PARITY.csv](FEATURE-PARITY.csv).

## Visual comparison

There is no valid visual target. An earlier automated comparison used the GitHub repository page as its target and scored 47%; that number says nothing about this product. No visual similarity is claimed for this design.

## Clean-room rule

Protocols and observable behaviour are used. Layout, wording, icons (Lucide, ISC) and colours are our own.
