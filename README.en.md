<div align="center">

<img src="./public/icons/icon-128.png" alt="MarkVault X" width="96" />

# MarkVault X

**Local-first bookmark organizer, archiver, and media vault for X (Twitter).**

[日本語](./README.md) | **English**

<!--
[![Microsoft Edge Add-ons](https://img.shields.io/badge/Edge%20Add--ons-Install-0078D7)](https://microsoftedge.microsoft.com/addons/)
[![Chrome Web Store](https://img.shields.io/badge/Chrome%20Web%20Store-Install-4285F4)](https://chromewebstore.google.com/)
-->

</div>

<!-- Screenshot placeholder: uncomment after adding images
![MarkVault X Dashboard](./docs/screenshot-dashboard.png)
-->

## Overview

**MarkVault X** is a Chromium browser extension (Manifest V3) designed for users who want to actually organize, search, and keep their X (Twitter) bookmarks without relying on external cloud servers.

All bookmark metadata, thumbnails, notes, and saved media stay strictly inside your browser (`IndexedDB` / `OPFS`), keeping your library fast, private, and under your full control.

## Key Features

- **Local-First & Private**: Zero external servers, tracking, or telemetry. Everything is stored locally on your device.
- **Fast Sync & Multi-Account Support**: Sync bookmarks directly from X while keeping multiple X accounts separated cleanly.
- **Flexible Organization**: Organize with custom folders, tags, personal notes, and **auto-classification rules** (automatically assign folders when specific tags are added).
- **Inbox Triage & Swipe Mode**: Quickly clear out newly synced bookmarks with keyboard/swipe triage and instant Undo (`Ctrl+Z`).
- **Quick Organize on X**: Categorize posts into folders or tags right after bookmarking directly from X without switching tabs.
- **Power Search**: Search across post text, authors, notes, folders, and tags with `AND` / `OR` / grouping and Japanese Kana/Romaji-friendly matching.
- **Media Vault & Lightbox**: Beyond automatic thumbnail caching, save full-resolution images and MP4 videos locally in `OPFS` with zoomable lightbox viewing. Enable **Auto Vault** on any folder to archive original media automatically the moment you organize a post.
- **Resilient Against Deleted Posts & Suspended Accounts**: Once synced, post text, quoted posts, and compressed thumbnails are cached locally in `IndexedDB`. Even if the original post is deleted or the author's account is suspended, your saved bookmarks remain viewable inside MarkVault X.
- **Export, Backup & Local Sync**:
  - Export all, filtered, or currently selected bookmarks to **CSV / JSON / Media Bundle ZIP**.
  - Full backup/restore ZIP and optional local folder sync across devices.
  - Optional local HTTP API integration (`localhost` / `127.0.0.1`, opt-in only).

### Local Archiving & Preservation

MarkVault X keeps your synced bookmarks accessible even when content disappears from X:

- **Automatic Preservation (on sync)**: Post text, author metadata, quoted posts, and lightweight WebP thumbnails (with automatic fallback when original URLs return 404).
- **Full Media Preservation (Media Vault)**: Save full-resolution images and MP4 videos directly to `OPFS` manually or via **Auto Vault** folders for offline playback and export.

## Installation

### From Releases (Pre-built ZIP)

1. Download the latest `markvault-x-v*.zip` from the [Releases](https://github.com/Asei0101/MarkVaultX/releases) page.
2. Extract the ZIP file to any folder on your PC.
3. Open `chrome://extensions` (Chrome) or `edge://extensions` (Edge) and enable **Developer mode**.
4. Click **Load unpacked** and select the extracted folder.

### Build from Source

Requires Node.js (LTS) and npm.

```bash
git clone https://github.com/Asei0101/MarkVaultX.git
cd MarkVaultX
npm install
npm run typecheck
npm run test
npm run build
```

Load the generated `dist/` folder via **Load unpacked** in your browser's extensions page.

## Privacy

MarkVault X does not collect, transmit, or sell any user data. All processing happens locally inside your browser.  
For full details, see [PRIVACY.md](./PRIVACY.md).

## Disclaimer

MarkVault X is an unofficial third-party extension and is **not** affiliated with, endorsed by, or connected to X Corp. Use responsibly in accordance with X's Terms of Service.

## License

Released under the [MIT License](./LICENSE).
