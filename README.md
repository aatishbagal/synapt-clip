# SynaptClip

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/images/logo/png/SynaptV2_White_PNG_512sq.png">
    <img src="./assets/images/logo/png/SynaptV2_Black_PNG_512sq.png" alt="SynaptClip" width="120">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/aatishbagal/synapt-clip/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/aatishbagal/synapt-clip?label=release&color=3b82f6"></a>
  <a href="https://github.com/aatishbagal/synapt-clip/actions/workflows/ci.yml"><img alt="CI status" src="https://img.shields.io/github/actions/workflow/status/aatishbagal/synapt-clip/ci.yml?label=CI"></a>
  <a href="https://github.com/aatishbagal/synapt-clip/releases"><img alt="Total downloads" src="https://img.shields.io/github/downloads/aatishbagal/synapt-clip/total?label=downloads&color=3b82f6"></a>
  <a href="./LICENSE"><img alt="License" src="https://img.shields.io/github/license/aatishbagal/synapt-clip?label=license"></a>
</p>

A clipboard manager for Linux, Windows and macOS, built with Rust and Tauri v2. Captures clipboard history, provides search, and optionally integrates with [Synapt](https://github.com/aatishbagal/synapt) for cross-device clipboard sharing over LAN.

Currently in active development.

## Prerequisites

- Rust (stable toolchain): https://rustup.rs
- Node.js 20 or later
- Tauri CLI v2: `cargo install tauri-cli`

### Linux (Fedora)

```bash
sudo dnf install webkit2gtk4.1-devel libsoup3-devel libayatana-appindicator-gtk3-devel openssl-devel gcc pkg-config
```

### Linux (Ubuntu/Debian)

```bash
sudo apt install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev libssl-dev gcc pkg-config
```

## Setup

```bash
npm install
cd src-tauri
cargo sqlx database create --database-url "sqlite:./synaptclip.db"
cargo sqlx migrate run --database-url "sqlite:./synaptclip.db"
cd ..
```

## Running in Development

Standard launch:

```bash
cargo tauri dev
```

Force X11 mode on Wayland (recommended for GNOME Wayland):

```bash
GDK_BACKEND=x11 cargo tauri dev
```

Or use the dev script:

```bash
./scripts/dev-x11.sh
```

## Build Notes

If you hit compiler errors related to `clang` and `ccache`, set the C compiler explicitly:

```bash
CC=/usr/bin/clang cargo tauri dev
```

## Architecture

See `references/` for architecture and development guidelines:

- `docs/ROADMAP.md` -- version-by-version feature plan
- `docs/CONTRIBUTING.md` -- dev environment setup, code style, platform detection patterns
- `api-contract.md` -- Synapt integration API specification

## Features

### Quick Paste
- Press Ctrl+Alt+V (Control+Option+V on a Mac) to pick a recent clip without opening the panel. Keep the other keys held and press V again to move on, then release to paste
- Three designs, 3, 6 or 9 clips, and a choice of position on screen
- Pastes into the app you were using on Windows, X11 and macOS. macOS needs the Accessibility permission; on Wayland the clip is copied for you to paste
- A short tutorial with made-up clips

### Clipboard Capture
- Background clipboard monitoring on Windows, macOS, X11, Wayland wlroots, and Wayland GNOME (via GCH extension)
- Runtime backend detection -- single binary, no user configuration required
- Duplicate detection, configurable history limit

### Search
- Prefix, substring, and fuzzy (typo-tolerant) search
- Real-time results with match highlighting and ranked output
- Pinned and recent clips surface first

### Organization
- Pin clips permanently, user-defined categories, bulk operations
- Smart automatic grouping by content prefix
- View and edit a clip, and save the result as a new one
- Non-destructive delete with undo
- Auto-categorization -- new clips are classified as Link, File Path, Code, Email, or Color

### System
- Global hotkey to show the panel from anywhere (configurable in Settings)
- Full keyboard control of the panel, with a shortcut guide (press ? in an empty search box)
- Optional auto-start on login
- File-based error logging with log rotation; crash reporter writes panic context to disk

### Storage
- SQLite with compressed content for clips over 512 bytes
- Configurable auto-expiry

### Synapt Integration (optional)
- Send and receive clipboard content across LAN devices when [Synapt](https://github.com/aatishbagal/synapt) is installed
- Browse the clipboard of a paired device that shares it with you
- No dependency on Synapt -- integration activates at runtime if detected

## Synapt Integration

When Synapt is installed and running on the same machine, SynaptClip gains cross-device clipboard sync.

### What it enables

- A Devices section appears in the panel showing trusted peers discovered by Synapt
- Any clip in your history can be sent to a peer device from the right-click context menu
- The most recent clipboard entry can be sent directly from the Devices section
- Clips received from a peer appear in your local history, marked with the sender's device name
- The tray icon tooltip shows how many devices are connected
- "Browse clipboard" on a device shows its recent clips, if that device shares them. Sharing is off by default and is turned on in Synapt's Settings on that device. Both devices need version 0.7.0 of both apps
- Typing `clip:` in Synapt searches your clipboard history

### How it works

SynaptClip polls Synapt's local API on port 57321 at startup and every 10 seconds. If Synapt is running, integration features appear. If Synapt is not running, SynaptClip works normally with no error.

Sent clips are transferred using Synapt's existing encrypted peer-to-peer transfer layer. Received clips arrive via a local webhook on port 57322 and are stored in the clip history.

### Setup

1. Install and run Synapt on both devices.
2. Pair the devices in Synapt using the device picker.
3. Launch SynaptClip on both devices.
4. SynaptClip detects Synapt automatically. No additional configuration is required.

## Related

- [Synapt](https://github.com/aatishbagal/synapt) -- Spotlight-style launcher and LAN file utility
- [synapt-core](https://github.com/aatishbagal/synapt-core) -- shared type library used across the Synapt apps

## License

Copyright 2026 Aatish Bagal

Licensed under the Apache License, Version 2.0. See [LICENSE](./LICENSE) for the full text.
