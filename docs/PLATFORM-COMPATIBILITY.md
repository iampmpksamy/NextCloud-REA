# Platform Compatibility Matrix — 6DAiNAS Cloud

**Milestone:** M01 (`v0.1.0`)
**Policy:** No platform is marked `PASS` unless actually built and verified on that target. Unavailable platforms are recorded honestly as `DEFERRED` or `NOT TESTED / PLATFORM UNAVAILABLE`.

| Platform | Target Stack | M01 Scope | Current Build / Test Status | Notes & Blockers |
|---|---|---|---|---|
| **Web Desktop (`1920x1080`, `1366x768`)** | Angular 22.3 + PWA | **In Scope (M01)** | **Implemented & Tested (M01)** | Verified via Angular prod build + Playwright E2E |
| **Web Tablet (`768x1024`)** | Angular 22.3 Responsive | **In Scope (M01)** | **Implemented & Tested (M01)** | Adaptive drawer nav & single-row/card explorer |
| **Web Mobile (`390x844`)** | Angular 22.3 + PWA | **In Scope (M01)** | **Implemented & Tested (M01)** | Mobile bottom/drawer nav, zero horizontal overflow |
| **Windows Native Desktop** | Tauri 2 + Rust (`crates/sync-contracts`) | Architecture + Rust crate contract only | **M04 Deferred** (Rust `sync-contracts` unit tests run locally) | MSVC 2026 & WebView2 present; full Tauri 2 desktop app starts in M04 |
| **Linux Native Desktop** | Tauri 2 + Rust | Architecture + Rust crate contract only | **M04 Deferred** | WSL2 Ubuntu available for future Linux builds |
| **macOS Native Desktop** | Tauri 2 + Rust | Architecture + cross-platform parity | **M04 Deferred / PLATFORM UNAVAILABLE** | Windows host lacks macOS / Xcode / code-signing toolchain |
| **Android Phone & Tablet** | Capacitor + Native Plugins | Architecture documented only | **M05 Deferred** (`NOT TESTED`) | Android SDK `android-37.0` + Java 20 present locally; Capacitor wrapper deferred to M05 |
| **iOS & iPadOS** | Capacitor + Xcode + File Provider | Architecture documented only | **M05 Deferred / PLATFORM UNAVAILABLE** | Windows host lacks macOS / Xcode / iOS Simulator |

## Native Mobile & Desktop Architectural Constraints (Summary)
- **Android / iOS Background Limits:** Android Doze/WorkManager and iOS `BGAppRefreshTask` forbid permanent background sync daemons; mobile apps rely on on-demand sync, camera upload jobs, and push triggers rather than continuous desktop-style `inotify` watching.
- **OS Credential Storage:** Web uses HTTP-only API session cookies; Desktop (M04) uses OS Keyring; Mobile (M05) uses Android Keystore / iOS Keychain via native plugins.
- **No Fake Wrappers:** Milestone 01 does not claim desktop or mobile apps are completed.
