// MP-WP44 evidence: the shell and the constellation page as a development build
// mounts them, answering from the synthetic fixture. Query: theme, lang, chats.
import type { Invoke } from "../../../../src/reader.js";
import { createLivingMapPage } from "../../../../src/ui2/constellation/living/page.js";
import { createI18nController } from "../../../../src/ui2/i18n/index.js";
import { createUi2Pages, ensureUi2Styles, mountUi2Shell } from "../../../../src/ui2/shell/entry.js";
import { livingMapColumns, livingMapFixture } from "../../../../test/fixtures/living-map.js";

const query = new URLSearchParams(location.search);
const columns = livingMapColumns(livingMapFixture(Number(query.get("chats") ?? 9000), query.has("dense")));

const invoke = (async (command: string, args?: { id?: string }) => {
  if (command === "read_living_map") return structuredClone(columns);
  const i = columns.ids.indexOf(args?.id ?? "");
  if (command === "read_conversation") {
    const summary = {
      id: args!.id, provider: columns.apps[columns.app[i]!], conversation_id: "synthetic", title: columns.titles[i],
      source_url: "", captured_at: "2026-12-31T00:00:00Z", message_count: 2, snapshot_count: 1,
      completeness: "complete", warnings: [],
    };
    return {
      summary,
      capture: {
        title: columns.titles[i], provider: summary.provider, warnings: [], completeness: "complete",
        messages: [
          { id: "1", role: "user", text: "Aku mau putuskan ini hari ini. Apa pilihannya?", format: "plain", attachments: [] },
          { id: "2", role: "assistant", text: "Ada dua pilihan. Yang pertama lebih murah, yang kedua lebih cepat.", format: "plain", attachments: [] },
        ],
      },
    };
  }
  if (command === "list_snapshots") return [];
  if (command === "read_constellation") {
    return { topics: [], topics_truncated: false, topic_order: [], nodes: [], edges: [], nodes_truncated: false, edges_truncated: false, truncated: false, store_empty: true };
  }
  if (command === "list_staged_generations") return [];
  return null;
}) as Invoke;

localStorage.setItem("abadika.ui2.preferences", JSON.stringify({ theme: query.get("theme") ?? "dark" }));
location.hash = "#ui2=%2Fconstellation";
const i18n = createI18nController({ initialLocale: query.get("lang") === "id" ? "id" : "en" });
await ensureUi2Styles();
const pages = createUi2Pages({ invoke });
// `switch` shows the development switch as built; otherwise the living page is mounted
// directly so that measurements can reach its engine.
if (!query.has("switch")) {
  pages.constellation = (context) => {
    const page = createLivingMapPage({ ...context, invoke });
    Object.assign(window, { living: page });
    return page;
  };
}
const shell = mountUi2Shell(document.getElementById("app")!, { i18n, pages, onLock: () => {} });
Object.assign(window, { shell });
