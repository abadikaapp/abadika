# Abadika

[![CI](https://github.com/abadikaapp/abadika/actions/workflows/ci.yml/badge.svg)](https://github.com/abadikaapp/abadika/actions/workflows/ci.yml)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](./LICENSING.md)

**Models change. Your memory stays.**

Abadika (formerly Mind Place) saves your ChatGPT, Claude and Gemini conversations into one encrypted archive on your own PC. You can read and search them in one place, keep notes by topic, and let AI apps you approve read them.

It is a Rust archive core, a Tauri 2 desktop app and a Manifest V3 browser extension. Windows x64 is the qualified platform.

## What it does

- **Import**: bring in the export files from ChatGPT, Claude and Gemini (Google Takeout).
- **Save from the browser**: save the ChatGPT, Claude or Gemini conversation you have open. A manual save can load older messages within limits, with progress, **Stop & save** and **Cancel**.
- **Optional automatic saving**: off by default and turned on separately for each site. It saves only messages that are already loaded and never scrolls.
- **Encrypted archive**: opens with your password and locks when the PC sleeps, when Windows locks, and after 30 minutes without use.
- **Every saved copy is kept**: a new capture never overwrites an earlier one.
- **Search and read offline**: chats, notes and shared files in one search, with Markdown export.
- **Notes by topic**: an AI app on your PC can draft notes that quote your chats. Nothing is published until you publish it.
- **AI access you control**: connect apps on your PC, or Claude and Gemini on the web through Tailscale (read-only). Sharing is off until you turn it on.

The interface is in English and Indonesian.

## Architecture

```text
ChatGPT / Claude / Gemini tab          Export files
    │                                      │
    │ manual save or opt-in                │
    │ automatic saving                     │
    ▼                                      │
Browser extension                          │
    │ native messaging                     │
    ▼                                      ▼
Capture host ───────────────► Abadika desktop app (unlocked)
                                           │
                                           ▼
                                 encrypted local archive
                                           │
                       ┌───────────────────┼───────────────────┐
                       ▼                   ▼                   ▼
                read and search      notes by topic     AI apps you approve
```

Raw captures are the archive authority. Markdown and search text are derived views that can be rebuilt. Automatic captures are intentionally marked partial because the loaded DOM cannot prove that the complete remote conversation is present.

See [docs/current-product.md](./docs/current-product.md) for the storage and capture model, and [docs/README.md](./docs/README.md) for the broader architecture roadmap.

## Development

### Requirements

- Windows 11 x64 for the qualified desktop build
- Node.js 24+
- Rust 1.90+
- MSVC C++ build tools
- Microsoft WebView2

Install dependencies and start the desktop app:

```powershell
npm ci
npm run dev
```

Run the reader in a browser without the Tauri shell:

```powershell
npm run dev:web
```

### Verification

```powershell
npm run verify:repo
npm run typecheck
npm test
cargo fmt --all -- --check
npm run build
```

`npm run verify:repo` checks version alignment, extension permissions, and repository boundaries before the broader test suite runs.

## Build and package

Build the desktop app without an installer:

```powershell
npm run build
```

Build the Windows NSIS installer and portable payload:

```powershell
npm run dist:win
```

Generated output is written under `target/`, `release/`, `dist/`, and `outputs/`; these paths are intentionally not versioned. Third-party license notices are regenerated as part of the build.

The optional hosted ChatGPT tunnel helper (`tunnel-client.exe`) is not part of the package (MP-R1-WP09.8, decision O4), and Connections does not offer it when it is absent. Its code, pinned verification (`scripts/tunnel-helper.mjs`) and tests stay in the repository. The packaging checks fail if the helper is present.

The GitHub `Release build` workflow repeats the release checks on Windows and uploads the installer, portable ZIP, and SHA-256 checksums as workflow artifacts. Tag names must match the desktop version, for example `v1.0.0`.

## Browser setup

1. Open Abadika, go to **Connections**, and select **Register** next to Chrome, Edge or Brave.
2. Open the browser's extensions page, enable Developer mode, choose **Load unpacked**, and select the extension folder. The installer puts it in `%LOCALAPPDATA%\Abadika\extension`. In the portable version it is the `extension` folder next to `abadika.exe`.
3. Open a ChatGPT, Claude or Gemini conversation, click the Abadika button, and choose **Save this conversation**.

Abadika must be running and unlocked to save. Closing the window keeps it running in the system tray.

## Local storage

On Windows, the encrypted archive is stored under:

```text
%APPDATA%\Abadika\encrypted-vault-v1\
```

It holds the saved conversations, original import records, notes and search indexes. The portable version uses the same folder. User archives are never part of the application package or Git repository.

Keep your recovery code somewhere safe. If you lose both the password and the code, nobody can open the archive. Encrypted backups can be made in Settings, but **restoring one is not available in the app yet**, so keep your original export files.

## Privacy and security

- Abadika is local-first: the archive stays on your device. Text leaves it only through an AI app you connect, which sends what it reads to its provider.
- Apps on your PC that you add can read all saved chats, including private ones. Web apps can read every chat except the ones you keep private, only after you confirm sharing and allow the sign-in.
- For web apps, recognized passwords, keys and private links are masked. This is best-effort, not a guarantee.
- The extension has no access to any site by default. Automatic saving asks only for the site you turn on.
- Automatic saving never scrolls, changes the scroll position, or loads older history.
- Loading older messages runs only inside a manual save and is bounded and cancellable.
- Private windows and chats known to be temporary are not saved.
- Saved Markdown/HTML is sanitized before rendering, and the desktop app uses a restrictive Content Security Policy.
- Encryption does not protect against malware that runs while the archive is open.

See [SECURITY.md](./SECURITY.md) for vulnerability reporting.

## Project status

Current desktop version: **1.0.0**

Current browser extension version: **1.4.2**

The installed Windows app has been tested on Windows 11 x64. The installer is not code-signed, so Windows may warn; check the SHA-256 value published with the release. Saving from the browser depends on how ChatGPT, Claude and Gemini build their pages, so a change on their side can break it until Abadika is updated.

See [CHANGELOG.md](./CHANGELOG.md) for release notes.

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](./CONTRIBUTING.md) before changing capture permissions, archive persistence, automatic saving, or packaging behavior.

Abadika builds on lessons from the open-source AI tooling ecosystem, especially [Chat On Steroids](https://github.com/totec448-spec/chat-on-steroids). See [ACKNOWLEDGEMENTS.md](./ACKNOWLEDGEMENTS.md) for project credits and architectural influence.

## License

| Part | License |
| --- | --- |
| Core, desktop app and everything not listed below | [AGPL-3.0-or-later](./LICENSE) |
| `src/` (user interface) and `extension/` (browser extension) | [MIT](./src/LICENSE) |

You may use, change, fork and sell Abadika. If you share a changed version of the AGPL parts, or let others use it over a network, you must offer them its source under the same license. The installed app as a whole is under AGPL-3.0-or-later.

See [LICENSING.md](./LICENSING.md) for the details. Third-party components keep their own licenses.
