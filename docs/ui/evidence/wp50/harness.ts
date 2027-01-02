// MP-WP50 evidence: the real shell with invented data. Query: page, state, theme, lang.
import type { Invoke } from "../../../../src/reader.js";
import { createI18nController } from "../../../../src/ui2/i18n/index.js";
import { createUi2Pages, ensureUi2Styles, mountUi2Shell } from "../../../../src/ui2/shell/entry.js";

const query = new URLSearchParams(location.search);
const state = query.get("state") ?? "done";
const at = new Date("2027-01-02T14:30:00").getTime();
const id = (n: number) => `root:${n.toString(16).padStart(64, "0")}`;
const names = ["Papers", "Thesis notes", "Invoices", "Recipes", "Travel"];
const status = (n: number, s: string, files: number, skipped: number, done: number | null, watch: string) =>
  ({ root_id: id(n), state: s, indexed_files: files, skipped_files: skipped, finished_at_ms: done, watch_state: watch });
const receipt = (ok: boolean, imported: number) => ({
  ok, alreadyComplete: false, imported, deduplicated: 0, rawOnly: 0, rejected: 0, indexSynced: true,
  errorCode: ok ? null : "E_IMPORT_ZIP", needsConfirmationAgain: false,
});
const backup: Record<string, unknown> = {
  running: { state: "running", name: "Abadika backup 2027-01-02 1430", seq: 1 },
  done: { state: "succeeded", name: "Abadika backup 2027-01-02 1430", finished_at: at / 1000, seq: 1 },
  failed: { state: "failed", error_code: "MP_BACKUP_IO", finished_at: at / 1000, seq: 1 },
};
const imported: Record<string, unknown> = {
  running: { state: "running", progress: { phase: "publishing", done: 120, total: 300 }, cancelling: false, seq: 1 },
  done: { state: "succeeded", finished_at: at / 1000, seq: 1, receipts: [receipt(true, 248), receipt(false, 0)] },
  failed: { state: "failed", error_code: "E_IMPORT_ZIP", finished_at: at / 1000, seq: 1 },
};
const answers: Record<string, unknown> = {
  get_security_status: { configured: true, locked: false, epoch: 1, retry_after_ms: 0, vault_mode: "encrypted" },
  get_archive_index_stats: { sources: 3, revisions: 9, chunks: 9, generation: 1, inserted_revisions: 0, update: "ready" },
  rebuild_archive_index: { sources: 4, revisions: 9, chunks: 9, generation: 2, inserted_revisions: 1 },
  get_vault_state_migration_status: { current_version: 10, target_version: 10, migration_required: false },
  get_storage_use: { archive: 1_240_000_000, search: 84_400_000, cache: 79_800_000 },
  get_auto_lock_settings: { lock_with_windows: true, idle_minutes: 30 },
  get_autostart: { enabled: false },
  get_local_mcp_status: { running: true },
  get_hosted_tunnel_status: { running: false, connection_verified: false },
  get_vault_backup_status: backup[state],
  get_import_status: imported[state],
  list_document_roots: names.map((name, i) => ({
    id: id(i + 1), canonical_path: `\\\\?\\C:\\Example\\${name}`, approval_state: "approved", virtual_prefix: `docs/${String(i + 1).padStart(16, "0")}`,
  })),
  list_document_root_statuses: [
    status(1, "ready", 128, 3, at, "checking"), status(2, "indexing", 40, 0, at - 86_400_000, "off"),
    status(3, "incomplete", 12, 0, at - 86_400_000, "off"), status(4, "failed", 7, 1, at, "off"), status(5, "never", 0, 0, null, "off"),
  ],
  list_conversations: ["Rencana liburan", "Budget 2027", "Resep rendang"].map((title, i) => ({
    id: `chat-${i}`, provider: ["claude", "chatgpt", "gemini"][i], conversation_id: `synthetic-${i}`, title, source_url: "",
    captured_at: "2026-12-31T00:00:00Z", message_count: 12 + i, snapshot_count: 1, completeness: "complete", warnings: [],
  })),
};
const invoke = (async (command: string) => structuredClone(answers[command] ?? null)) as Invoke;

localStorage.setItem("abadika.ui2.preferences", JSON.stringify({ theme: query.get("theme") ?? "dark" }));
location.hash = `#ui2=${encodeURIComponent(`/${query.get("page") ?? "sources"}`)}`;
const i18n = createI18nController({ initialLocale: query.get("lang") === "id" ? "id" : "en" });
await ensureUi2Styles();
mountUi2Shell(document.getElementById("app")!, { i18n, pages: createUi2Pages({ invoke }), onLock: () => {} });
