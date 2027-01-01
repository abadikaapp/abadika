# Current product architecture

This document describes the behavior shipped by the current Abadika desktop app and browser extension. The numbered architecture documents in this directory include future roadmap work and should not be read as implemented features.

## Components

Abadika has four product components:

1. **Browser extension** — captures the active ChatGPT, Claude or Gemini conversation after an explicit Save, or observes already-loaded messages after the user enables automatic saving for that site.
2. **Native capture host** — receives validated native-messaging requests and forwards them to the unlocked desktop app.
3. **Archive core** — owns immutable capture revisions, provider export imports, metadata, notes, search indexes and exports, and stores them encrypted.
4. **Tauri desktop app** — provides unlock and automatic locking, browsing, search, notes by topic, import, export, backup, browser registration and AI access.

The browser extension and native host communicate only for a capture request. The desktop app must be running and unlocked to save; otherwise the save is refused with "Abadika is locked or closed". Closing the window keeps the app in the system tray, and every automatic lock still applies.

## Optional AI connections

Sharing is off until the unlocked owner turns it on. Apps on this computer connect to a local MCP listener with their own key; they can read all saved chats and suggest drafts for review. Claude and Gemini on the web connect through Tailscale Funnel—either with Abadika's built-in on-demand helper (`web-access-v1`, verified by SHA-256) or an existing Tailscale installation—read-only, after the owner confirms sharing and allows each sign-in. They can read every chat except the ones kept private. Setup: [Claude](setup/remote-claude-custom-connector.en.md), [Gemini](setup/remote-gemini-app.en.md).

The outbound OpenAI Secure MCP Tunnel is not offered: since MP-R1-WP09.8 (decision O4) packages do not include its helper `tunnel-client.exe`, the packaging checks fail if it is present, and Connections hides its card. The tunnel code, its integrity checks and tests remain, so it can return later.

Local read-only setup for Claude Code and Antigravity is generated from one source (`scripts/lib/mcp-local-read-setup.mjs`) with guides in English ([docs/setup/mcp-local-read.en.md](setup/mcp-local-read.en.md)) and Indonesian ([docs/setup/mcp-local-read.id.md](setup/mcp-local-read.id.md)); real-client qualification of that setup is a separate local gate (MP-R1-WP02).

Stop, lock and revoke close remote access. A running helper is not proof that the account or network connection works.

## Capture modes

### Manual save

The extension receives `activeTab` access from the user's action and captures the current conversation. Optional history loading is part of that explicit job only. When enabled, the extension restores the bottom position first, traverses upward through rendered history in bounded steps, retains messages before virtualization removes them, and exposes progress plus **Stop & save** and **Cancel** controls.

Manual capture remains partial when the page cannot prove that all remote history, branches, or original attachments were exposed.

### Automatic loaded-message save

Automatic saving starts disabled. Each of ChatGPT, Claude and Gemini has its own switch, and turning one on requests only that site's optional access. While enabled, conversation navigation and loaded DOM changes are observed with debouncing/checkpoints so streaming responses do not produce a write for every token.

Automatic saving has a strict boundary: it may inspect only what the page has already rendered. It must not scroll, change scroll offsets, or request older history. Every automatic revision is therefore stored with partial provenance.

Disabling automatic saving for a site removes its observer and optional origin access. A native write that was already submitted may still finish; an uncertain acknowledgement is reported rather than silently retried.

## Archive model

Distinct capture contents are immutable revisions. Repeating an identical capture deduplicates by content. A newer partial automatic window may become the latest view without deleting earlier larger/manual revisions.

On Windows the encrypted archive is stored in:

```text
%APPDATA%\Abadika\encrypted-vault-v1\
```

Representative layout:

```text
encrypted-vault-v1/
  vault-v1.json            key envelope (no usable key without the password or recovery code)
  archive-index.sqlite3    encrypted catalog
  state.sqlite3            encrypted notes and settings data
  index.sqlite3            encrypted search index
  archive/                 encrypted saved conversations
  import-raw/              encrypted original import records
  import-evidence/         encrypted import evidence
```

The older unencrypted layout (`archive-v1/`) is supported only for archives that already use it. New installations do not create it, and there is no in-app conversion. Encrypted backups can be made in the app; restoring one in the app is not available yet.

Raw capture records preserve source identity, timestamps when exposed by the provider, capture method, completeness, warnings, message content, and attachment references. Markdown and search text are derived data.

## Privacy boundaries

- Automatic saving requires explicit opt-in.
- The extension declares no unconditional content script and no required host permission.
- Private windows and chats known to be temporary are not captured.
- Automatic saving never scrolls.
- Manual scrolling is bounded, visible, stoppable, and attached to an explicit Save job.
- Saved rich text is sanitized before rendering.
- The reader's Content Security Policy blocks remote execution and unexpected network content.

## Platform status

Windows x64 is the qualified build target. The source layout is portable, but browser registration, packaging, and installed-app behavior on macOS/Linux are not currently qualified.

This document describes desktop version **1.0.1** and extension version **1.4.3**.
