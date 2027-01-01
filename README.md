<p align="center">
  <img src="build/icon.png" width="128" alt="TG Drive">
</p>

<h1 align="center">TG Drive</h1>

<p align="center">
  <img src="https://img.shields.io/github/v/release/hiexer/TG-Drive?include_prereleases" alt="Release">
  <img src="https://img.shields.io/github/downloads/hiexer/TG-Drive/total" alt="Downloads">
  <a href="./LICENSE">
    <img src="https://img.shields.io/badge/License-MIT-brightgreen?style=for-the-badge" alt="License: MIT">
  </a>
</p>

<p align="center">
  <a href="https://github.com/hiexer/TG-Drive/releases/latest/download/TG-Drive-Portable.exe">
    <img src="https://img.shields.io/badge/Download-Windows-0078D6?style=for-the-badge" alt="Download for Windows">
  </a>
  <a href="https://github.com/hiexer/TG-Drive/releases/latest/download/TG-Drive.AppImage">
    <img src="https://img.shields.io/badge/Download-Linux-E95420?style=for-the-badge&logo=linux&logoColor=white" alt="Download for Linux">
  </a>
</p>
A desktop cloud-storage app that keeps your files in your own Telegram account. Runs on Windows and Linux.

## Features
- Sign in with your own Telegram API ID and hash
- Home page = **Saved Messages**
- Every folder = a **private channel**, including folders inside folders
- Files over 2,097,152,000 bytes (the non-Premium limit) are split automatically and shown as one file
- Upload (button or drag and drop), download, rename, delete, cancel

## Using the app

### Run
- **Windows:** run `TG-Drive-Portable.exe`. It is unsigned, so SmartScreen may warn: *More info > Run anyway*.
- **Linux:** `chmod +x TG-Drive.AppImage && ./TG-Drive.AppImage`
  On a FUSE error, install FUSE 2 (`libfuse2`, or `libfuse2t64` on newer Ubuntu), or add `--appimage-extract-and-run`.

### Sign in
1. Go to <https://my.telegram.org>, open **API development tools** and create an app.
2. Enter the API ID, API hash and your phone number (with country code).
3. Enter the login code, then your two-step password if you have one.

Never commit or share your API hash. The app asks for it at sign-in, so it is not in the source code.

## Development

### Requirements
- Node.js 22 and npm
- Internet access (the first build downloads Electron and packaging tools)

### Setup, test, run
```bash
npm ci        # install the exact versions in package-lock.json
npm test      # tests use a simulated Telegram; no account needed
npm start     # open the app
```

### Build
Run these on Linux. Output goes to `dist/`.

| Target | Command | Output |
|---|---|---|
| Both | `npm run dist` | the two files below |
| Windows | `npx electron-builder --win portable --x64 --publish never` | `dist/TG-Drive-Portable.exe` |
| Linux | `npx electron-builder --linux AppImage --x64 --publish never` | `dist/TG-Drive.AppImage` |

The Windows portable build does not need Wine. An installer (`--win nsis`) does.

## Project layout
| Path | Purpose |
|---|---|
| `main.js` | Electron main process: window, login, transfer queue |
| `preload.js` | The only bridge between the interface and the main process |
| `src/drive.js` | Folders, files, splitting and rejoining |
| `src/telegram.js` | Telegram API calls (GramJS) |
| `ui/` | Interface (HTML, CSS, JavaScript) |
| `test/` | Automated tests |
| `build/icon.png` | App icon used by the build |
| `package.json`, `package-lock.json` | Dependencies and build settings |

## What to commit
Commit everything in the table above, plus `README.md` and `.gitignore`.

Do **not** commit `node_modules/` or `dist/` (both are regenerated), or any saved login. `.gitignore` already excludes them.
Publish the built `.exe` and `.AppImage` as release downloads (for example GitHub Releases), not in the repository.

## How data is stored
- There is no database. Each file's caption records its name, size and part number.
- A folder channel's description records its parent folder.
- Only files uploaded by this app are listed.
- Don't edit these captions or descriptions in Telegram.

## Limitations
- Files are not end-to-end encrypted: Telegram can read them.
- Telegram limits how many channels you can have and how quickly you can create them.
- Telegram gives no storage guarantee for this use. Keep another copy of anything important.
- Interrupted transfers restart from the beginning.
- Empty files cannot be stored.
- The login session is saved on your computer, encrypted when the OS keychain allows. Log out on shared machines.
- Tested against a simulated Telegram, not a live account. The Windows build has not been run on Windows.

##License

MIT
