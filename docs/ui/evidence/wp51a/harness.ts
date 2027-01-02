// MP-WP51a evidence: every page of the real shell with invented data. Query: page, theme, lang, short.
import "../../../../src/base.css";
import type { Invoke } from "../../../../src/reader.js";
import { createConstellationPage } from "../../../../src/ui2/constellation/page.js";
import { createI18nController } from "../../../../src/ui2/i18n/index.js";
import { createUi2Pages, ensureUi2Styles, mountUi2Shell } from "../../../../src/ui2/shell/entry.js";
import { livingMapColumns, livingMapFixture } from "../../../../test/fixtures/living-map.js";

const query = new URLSearchParams(location.search);
const short = query.has("short");
const day = Date.UTC(2026, 11, 20, 10);
const src = (n: number) => `src:v1:${n.toString(16).padStart(64, "0")}`;
const root = (n: number) => `root:${n.toString(16).padStart(64, "0")}`;
const columns = livingMapColumns(livingMapFixture(600));
const some = <T>(rows: T[]): T[] => (short ? rows.slice(0, 1) : rows);

const texts = [
  "Keep the capture host in Rust: it handles untrusted browser input and must never corrupt the archive.",
  "Clean EEG data in this order: bad channels, filter, re-reference, then ICA.",
  "Save chats only when you ask; automatic saving may read the open page but never scrolls.",
  "The weekly plan fits classes in the mornings and app work in the evenings.",
  "K-Means needs the number of clusters chosen up front.",
  "Thesis draft is due in March; the methods chapter comes first.",
];
const chats = Array.from({ length: 40 }, (_, i) => ({
  id: src(i + 1), conversation_id: `synthetic-${i}`, provider: ["claude", "chatgpt", "gemini"][i % 3],
  title: ["Capture host: Rust or Go?", "Thesis outline review", "Weekly planning", "Palette ideas"][i % 4],
  source_url: "", conversation_date: "2026-12-20T10:00:00Z", date_source: "provider-updated", captured_at: "2026-12-20T10:00:00Z",
  message_count: 8, snapshot_count: 1, completeness: i ? "complete" : "partial", warnings: [],
}));
const messages = Array.from({ length: short ? 2 : 12 }, (_, i) => ({
  id: `m${i}`, role: i % 2 ? "assistant" : "user", format: "markdown", attachments: [],
  text: i % 2 ? "I would keep it in Rust. It runs briefly, reads input from the browser, and has to stay correct. ".repeat(3) : "Which one should we use?",
}));
const conversation = {
  summary: chats[0], snapshot_id: "1".padStart(64, "0"),
  capture: {
    schema_version: 1, provider: "claude", conversation_id: "synthetic-0", source_url: "", title: chats[0]!.title,
    captured_at: chats[0]!.captured_at, capture_method: "manual-dom", completeness: "partial", warnings: [], messages,
  },
};
const nodes = Array.from({ length: 30 }, (_, i) => ({
  key: `app/decision/n${i}`, topic_slug: "app", topic_name: "App", kind: "decision", title: texts[i % texts.length]!.slice(0, 60),
  summary: texts[i % texts.length], status: "active", degree: 1,
}));
const evidence = [{ id: src(1), provider: "claude", title: "Capture host: Rust or Go?", captured_at: "2026-12-20T10:00:00Z", message_count: 8, evidence_kind: "support" }];
const names = ["Papers", "Thesis notes", "Invoices", "Recipes", "Travel"];
const answers: Record<string, unknown> = {
  get_security_status: { configured: true, locked: false, epoch: 1, retry_after_ms: 0, vault_mode: "encrypted" },
  get_archive_index_stats: { sources: 40, revisions: 9, chunks: 9, generation: 1, inserted_revisions: 0, update: "ready" },
  get_vault_state_migration_status: { current_version: 10, target_version: 10, migration_required: false },
  get_storage_use: { archive: 1_240_000_000, search: 84_400_000, cache: 79_800_000 },
  get_auto_lock_settings: { lock_with_windows: true, idle_minutes: 30 },
  get_autostart: { enabled: false },
  get_local_mcp_status: { running: true, endpoint: "x" },
  get_hosted_tunnel_status: { running: false, tunnel_id: null, connection_verified: false },
  get_cloud_gateway_status: { waiting: [] },
  get_setup: { registered_browsers: ["chrome"] },
  list_local_mcp_clients: some([1, 2, 3].map((n) => ({ id: `client:v1:${n}`, display_name: `Local app ${n}`, state: "enabled", policy_revision: 1 }))),
  list_local_mcp_client_sources: [],
  list_memory_inspection: [],
  list_conversations: some(chats),
  read_conversation: conversation,
  list_snapshots: [{ snapshot_id: conversation.snapshot_id, captured_at: chats[0]!.captured_at, message_count: 8, completeness: "partial" }],
  list_document_roots: some(names.map((name, i) => ({
    id: root(i + 1), canonical_path: `\\\\?\\C:\\Example\\${name}`, approval_state: "approved", virtual_prefix: `docs/${String(i + 1).padStart(16, "0")}`,
  }))),
  list_document_root_statuses: some(names.map((_, i) => ({
    root_id: root(i + 1), state: "ready", indexed_files: 40 + i, skipped_files: 0, finished_at_ms: day, watch_state: "checking",
  }))),
  list_curated_memories: {
    topics: [{ slug: "app", name: "App", is_project: true, node_count: 30 }], topics_truncated: false,
    items: some(nodes.map((n, i) => ({ ...n, updated_at_ms: day - i * 86_400_000 }))), total: short ? 1 : 30, truncated: false, store_empty: false,
  },
  read_constellation_node: {
    ...nodes[0], body: null, aliases: [], asserted_by: "model", supersedes: null, superseded_by: null, relations: [], relations_truncated: false,
    revisions: [{ rev: 1, op: "upsert", summary: texts[0], recorded_at_ms: day, asserted_by: "model", is_current: true }],
    evidence: { source_count: 1, passage_count: 1, quotes: [] }, updated_at_ms: day, current_rev: 1, model_id: null,
  },
  resolve_curated_node_chats: evidence,
  read_constellation: {
    topics: [{ slug: "app", name: "App", is_project: true, node_count: 30 }], topics_truncated: false, topic_order: ["app"], nodes: some(nodes),
    edges: [], nodes_truncated: false, edges_truncated: false, truncated: false, store_empty: false,
  },
  list_staged_generations: [],
  read_living_map: columns,
  read_living_card: { total: 1, not_curated: 0, notes: [{ kind: "decision", title: "Use QRIS first", summary: "", why: null, superseded: false, replaced_by: null, quotes: ["Ok."] }] },
  read_living_topic: { total: 0, not_curated: 0, notes: [] },
};
const invoke = (async (command: string) => structuredClone(answers[command] ?? null)) as Invoke;

localStorage.setItem("abadika.ui2.preferences", JSON.stringify({ theme: query.get("theme") ?? "light" }));
location.hash = `#ui2=${encodeURIComponent(`/${query.get("page") ?? "home"}`)}`;
const i18n = createI18nController({ initialLocale: query.get("lang") === "id" ? "id" : "en" });
await ensureUi2Styles();
const pages = createUi2Pages({ invoke });
pages.constellation = (context) => {
  const page = createConstellationPage({ ...context, invoke });
  Object.assign(window, { living: page.living });
  return page;
};
mountUi2Shell(document.getElementById("app")!, { i18n, pages, onLock: () => {} });
