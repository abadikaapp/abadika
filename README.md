<h1 align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/readme/hero-dark.webp">
  <img src="./docs/assets/readme/hero-light.webp" alt="Abadika. Models change. Your memory stays. A paper archway in the shape of the letter A holds one orange slip.">
</picture>
</h1>

<p align="center">
  <a href="https://github.com/abadikaapp/abadika/releases/download/v1.0.0/Abadika-v1.0.0-windows-x64-setup.exe"><img src="https://img.shields.io/badge/Download_for_Windows-e8743b?style=for-the-badge" alt="Download for Windows"></a>
  <a href="https://github.com/abadikaapp/abadika/releases/latest"><img src="https://img.shields.io/github/v/release/abadikaapp/abadika?style=for-the-badge&label=release&color=1b2350" alt="Latest release"></a>
  <a href="./LICENSING.md"><img src="https://img.shields.io/badge/license-AGPL--3.0_%2B_MIT-1b2350?style=for-the-badge" alt="License: AGPL-3.0 and MIT"></a>
</p>

<p align="center">
Abadika saves your ChatGPT, Claude and Gemini chats into one encrypted archive on your own PC.<br>
Search them in one place, keep notes by topic, and let AI apps you approve read them.<br>
Free and open source. Windows 11, 64-bit. English and Indonesian.
</p>

<table>
<tr>
<td width="33%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/readme/scattered-dark.webp">
  <img src="./docs/assets/readme/scattered-light.webp" alt="A pile of paper chats with one orange slip buried inside">
</picture>
<br><strong>The answer is in there somewhere</strong><br>
Import your exports from ChatGPT, Claude and Gemini, or save chats from the browser.
</td>
<td width="33%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/readme/archive-dark.webp">
  <img src="./docs/assets/readme/archive-light.webp" alt="The same chats in order on the shelves of an archive">
</picture>
<br><strong>One archive, on your PC</strong><br>
It is encrypted and opens with your password. A new copy never overwrites an older one.
</td>
<td width="33%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/readme/note-dark.webp">
  <img src="./docs/assets/readme/note-light.webp" alt="A note with a quote from the original chat">
</picture>
<br><strong>Chats become notes</strong><br>
An AI app can draft notes with quotes from your chats. Nothing is published until you publish it.
</td>
</tr>
</table>

## Find it by a word you remember

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/readme/search-dark.webp">
  <img src="./docs/assets/readme/search-light.webp" alt="Searching for tap in Abadika finds a note and the original chat about a leaking tap">
</picture>

<sub>The real app, with sample chats.</sub>

## Get started

1. **[Download the installer](https://github.com/abadikaapp/abadika/releases/download/v1.0.0/Abadika-v1.0.0-windows-x64-setup.exe)** and run it. It is not code-signed yet, so Windows may warn you. [Check the file first](https://github.com/abadikaapp/abadika/releases/tag/v1.0.0).
2. **Choose a password** and keep the recovery code somewhere outside your PC.
3. **Import** your export file from ChatGPT, Claude or Google Takeout.
4. **Save new chats from the browser**, if you want:
   1. In **Connections**, select **Register** next to Chrome, Edge or Brave.
   2. On the browser's extensions page, enable Developer mode, choose **Load unpacked**, and select the extension folder. In **Connections**, **Open folder** shows it. You can also find it at `%LOCALAPPDATA%\Abadika\extension`, or, in the portable version, in the `extension` folder next to `abadika.exe`.
   3. Open a chat, click the Abadika button, and choose **Save this conversation**. Abadika must be running and unlocked; the system tray is enough.

## Good to know first

- **Backups cannot be restored in the app yet.** You can make encrypted backups, but keep your original export files.
- **Nobody can reset your password.** If you lose both the password and the recovery code, the archive cannot be opened.
- **Saved chats can be partial.** Very long chats may stop at a limit, and Abadika marks them.
- **AI apps send what they read to their provider.** Sharing is off until you turn it on.
- **Automatic saving is off by default.** You turn it on for each site. It saves only messages that are already loaded and never scrolls.
- **Saving can break** when ChatGPT, Claude or Gemini change their pages, until Abadika is updated.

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

## Local storage

On Windows, the encrypted archive is stored under:

```text
%APPDATA%\Abadika\encrypted-vault-v1\
```

It holds the saved conversations, original import records, notes and search indexes. The portable version uses the same folder. User archives are never part of the application package or Git repository.

Keep your recovery code somewhere safe. If you lose both the password and the code, nobody can open the archive. Encrypted backups can be made in Settings, but **restoring one is not available in the app yet**, so keep your original export files.

## For developers

Abadika is a Rust archive core, a Tauri 2 desktop app and a Manifest V3 browser extension.

<details>
<summary><strong>How the parts fit together</strong></summary>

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

</details>

<details>
<summary><strong>Build it yourself</strong></summary>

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

### Build and package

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

</details>

Desktop version **1.0.0**, browser extension version **1.4.3**. See [CHANGELOG.md](./CHANGELOG.md) for what changed.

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
