# Changelog

All notable user-facing changes to Abadika (called Mind Place before 1.0.0) are documented here.

The project follows Semantic Versioning. The browser extension has an independent version because Chrome extension updates may ship without changing the desktop binary.

## 1.0.1 — 2027-01-01

### Added

- **Built-in web access without installing Tailscale.** Choose **Built in** in Connections and Abadika downloads a small SHA-256-verified helper (`web-access-v1`) once, then guides the Tailscale sign-in. Your existing Tailscale app keeps working; the two ways use different addresses.
- **Web sign-ins survive Lock.** With an owner password, approved web apps stay signed in across Lock (until 7 days unused, or 30 days after approval). **Sign out all** ends every sign-in.
- **Remote access resumes after unlock.** Remote access that you leave on starts again automatically after each unlock, until you press **Stop**, turn Sharing off, disconnect Tailscale, sign out all apps, or reset your password.
- **Cloudflare WARP warning.** Abadika warns when Cloudflare WARP may block web apps (DNS-only mode stays silent).
- **Local sharing resumes after unlock** when you left it on.
- **Configurable idle lock:** choose 30 minutes (default), 1 hour, 4 hours, or never in Settings. The PC going to sleep always locks.
- **Zoomable Constellation map:** pan and zoom smoothly across topics and sub-topics with starlight rendering, Focus mode, and a paged list.
- **Live import progress** in Archive showing item counts, percentage, and current file number for multi-file exports.
- **Resumable background search index rebuild:** full search index rebuilds now run in batches in the background so the app stays responsive.
- **Open folder** in Connections opens the browser extension folder directly, alongside the load steps.

### Changed

- A saved ChatGPT chat now takes its title from the browser tab rather than a heading inside a message, and saving the chat again corrects an older wrong title. **Extension 1.4.3:** reload the unpacked extension.
- The setup guides for Claude Code and Antigravity now clearly state that apps on this computer can read all saved chats until you revoke their access.
- Added the unified security threat model in [docs/security/THREAT-MODEL.md](./docs/security/THREAT-MODEL.md).

### Before you downgrade

- After running a search index rebuild with 1.0.1, going back to 1.0.0 makes its backup refuse the vault folder until `jobs.sqlite3` and `jobs.sqlite3-*` are deleted.

## 1.0.0

The first release under the name Abadika.

### License

- **The core and the desktop app are now under AGPL-3.0-or-later.** The user interface (`src/`) and the browser extension (`extension/`) stay under MIT. The installed app as a whole is under AGPL-3.0-or-later. Revisions already published under MIT stay under MIT. See [LICENSING.md](./LICENSING.md).

### Renamed from Mind Place to Abadika

- The app, installer, browser extension, commands and repository are now called Abadika. The repository is `abadikaapp/abadika`.
- **Abadika starts with a new, empty archive** in `%APPDATA%\Abadika`. It does not read, move or delete `%APPDATA%\Mind Place`, and it installs next to Mind Place instead of replacing it.
- Set up again after installing: register the browser in Connections, load the new extension from `%LOCALAPPDATA%\Abadika\extension`, then create new access for each AI app. The local MCP server is now called `abadika`, the key variable is `ABADIKA_MCP_TOKEN`, and the curation skill is `abadika-curate`.
- Environment variables that started with `MIND_PLACE_` now start with `ABADIKA_`.
- Labels inside the archive format and its encryption keep their original names, so the data format does not change.

### Added

- **Keeps running in the tray.** Closing the window now hides it: saving from the browser and AI access keep working, and every automatic lock still applies. Quit from the tray icon stops Abadika. The tray menu also opens the window and locks now.
- **Start with Windows** (Settings, off by default): Abadika opens when you sign in to Windows and asks for your password.
- **Save from ChatGPT, Claude and Gemini.** Manual saving loads older messages within limits and says when it stopped early. Automatic saving is off by default, is turned on per service and never scrolls.
- **Import** ChatGPT, Claude and Gemini (Google Takeout) exports into the encrypted archive.
- **Curated memory by topic.** An AI app on this computer can draft notes about a topic, with quotes from your chats. Nothing is published until you publish it. Constellation shows the notes and their links.
- **Claude and Gemini on the web can read your memory** through Tailscale Funnel, read-only and only after you allow each sign-in. After you confirm the sharing step they can read every chat except the ones you keep private. Recognized passwords, keys and private links are masked, best-effort.
- **Password change**, and a new password with the recovery code.
- **Automatic lock** when the PC sleeps, when Windows locks (can be turned off) and after 30 minutes without use.
- A new interface in English and Indonesian, with light and dark themes.

### Changed

- **The password now protects the archive key.** Unlocking needs the password and this Windows account, or the recovery code. New passwords need at least 12 characters; older, shorter ones still unlock. A copy of an older encrypted archive made before the upgrade can still be opened without the password by the same Windows account, so keep such a copy somewhere safe and delete it when you no longer need it. Only an archive created with this version has the full guarantee.
- Local AI apps you add can read all saved chats. Remove apps you no longer use in Connections.
- A browser that is still connected to a different copy of Abadika says so in Connections. You can switch it to this copy after you confirm.
- Backups let you choose the folder in the Windows folder window.
- Abadika is a single window: opening it twice brings the first window forward.
- The app and browser extension use the Abadika logo and its colours. The sidebar shows the logo with the name, and the extension has its own icon.
- Extension version 1.4.2. Load it again from `%LOCALAPPDATA%\Abadika\extension`, or from the `extension` folder of the portable version.

### Removed

- The hosted ChatGPT tunnel helper is no longer in the Windows package.

### Before you upgrade

- Older versions cannot open an archive after this version has upgraded it. Keep a copy first.
- An existing unencrypted archive stays unencrypted. There is no in-app conversion in this release.

### Known limits

- The installer is not code-signed, so Windows SmartScreen may warn. Check the SHA-256 value.
- Restoring a backup is not available in the app yet.
- Search uses the original text: a web app can learn that a masked word exists from whether a search finds it.
- Recovery and the password do not protect against malware that runs while the archive is open.

### Technical notes

- The encrypted archive catalog uses schema v3. The first start migrates an older catalog in one transaction and reads every saved capture once, so it takes longer for a large archive. Older builds refuse the new catalog.
- Backups use format v2 and include the original import records. This version refuses v1 backups made by older builds, and older builds refuse v2 backups. Backups are refused while an import runs.
- Importing into an encrypted archive is slower than the old unencrypted import. Measured on Windows x64: 10.6 minutes for 2,729 ChatGPT conversations and 15.6 minutes for 4,112 Gemini records.
- The native file picker is opened from Rust only; the interface has no dialog permission.

## 0.2.5 — 2026-10-16

### Added

- Optional automatic saving for currently loaded ChatGPT messages, disabled by default and enabled through optional origin permission.
- Immutable automatic capture revisions with explicit partial-capture provenance.
- Browser activation and status handling for automatic saving.

### Improved

- Faster manual history capture with bounded bottom-first traversal and progress controls.
- Original conversation/message timestamps for archive ordering when ChatGPT exposes them.
- Local archive revision browsing, Markdown export, search, and legacy archive import.
- Windows x64 packaging with a Tauri desktop reader and native capture host.

### Privacy and safety

- Automatic saving never scrolls the page or loads older messages.
- Manual scrolling runs only during an explicit Save job and remains stoppable/cancellable.
- Temporary/private conversation checks and minimal extension permissions remain enforced.
