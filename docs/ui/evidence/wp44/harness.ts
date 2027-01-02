// MP-WP44 evidence: the real UI2 shell and Constellation page, answering from
// the synthetic fixture. Query: theme, lang, chats, dense.
import type { Invoke } from "../../../../src/reader.js";
import { createConstellationPage } from "../../../../src/ui2/constellation/page.js";
import { createI18nController } from "../../../../src/ui2/i18n/index.js";
import { createUi2Pages, ensureUi2Styles, mountUi2Shell } from "../../../../src/ui2/shell/entry.js";
import { livingMapColumns, livingMapFixture } from "../../../../test/fixtures/living-map.js";

const query = new URLSearchParams(location.search);
const columns = livingMapColumns(livingMapFixture(Number(query.get("chats") ?? 9000), query.has("dense")));

const note = (kind: string, title: string, summary = "", why: string | null = null, replacedBy: string | null = null) => ({
  kind, title, summary, why, superseded: replacedBy !== null, replaced_by: replacedBy, quotes: ["Oke, kita pakai itu dulu."],
});
const notes = [
  note("decision", "Pakai pembayaran QRIS dulu, kartu menyusul", "", "Lebih murah dan bisa diuji lebih cepat."),
  note("question", "Siapa yang memeriksa hasil akhirnya?"),
  note("task", "Uji struk di printer kasir"),
  note("decision", "Bayar tunai saja", "", null, "Pakai pembayaran QRIS dulu, kartu menyusul"),
];

const invoke = (async (command: string, args?: { id?: string }) => {
  if (command === "read_living_map") return structuredClone(columns);
  if (command === "read_living_card") {
    const i = columns.ids.indexOf(args?.id ?? "");
    const state = columns.state[i];
    const shown = state === 3 ? notes.slice(3) : state === 1 ? notes.slice(0, 3) : notes;
    return { total: shown.length, not_curated: 0, notes: shown };
  }
  if (command === "read_living_topic") return { total: 3, not_curated: 4, notes: notes.slice(0, 3) };
  if (command === "read_constellation") {
    return {
      topics: [], topics_truncated: false, topic_order: [], nodes: [], edges: [], nodes_truncated: false,
      edges_truncated: false, truncated: false, store_empty: true,
    };
  }
  if (command === "list_staged_generations") return [];
  return null;
}) as Invoke;

localStorage.setItem("abadika.ui2.preferences", JSON.stringify({ theme: query.get("theme") ?? "dark" }));
location.hash = "#ui2=%2Fconstellation";
const i18n = createI18nController({ initialLocale: query.get("lang") === "id" ? "id" : "en" });
await ensureUi2Styles();
const pages = createUi2Pages({ invoke });
pages.constellation = (context) => {
  const page = createConstellationPage({ ...context, invoke });
  Object.assign(window, { living: page.living });
  return page;
};
const shell = mountUi2Shell(document.getElementById("app")!, { i18n, pages, onLock: () => {} });
Object.assign(window, { shell, columns });
