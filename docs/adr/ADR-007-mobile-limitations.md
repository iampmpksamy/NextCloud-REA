# ADR-007: Native Mobile Limitations

**Status:** Accepted (Milestone 01; Implementation in M05)

## Context
Android and iOS enforce strict background execution, battery optimization (Doze), and sandboxed file access policies.

## Decision
Use **Capacitor** with targeted native Kotlin/Swift plugins for secure credential storage, file pickers, biometric lock, and OS-compliant background task scheduling (`WorkManager` on Android, `BGTaskScheduler` / File Provider on iOS). Never assume desktop-style continuous background sync daemons work on mobile, and require macOS/Xcode CI + real-device checks before marking iOS/iPadOS complete.
