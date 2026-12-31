// MP-CONST-02 (WP16): visual evidence & scripted pan/zoom measurements for the
// zoomable Constellation page, rendered inside the real UI2 shell (real tokens,
// primitives, shell CSS) with a mocked native layer and synthetic data only.
// Output: docs/ui/evidence/mp-const-02/.
// Usage: node scripts/ui2-constellation-visual.mjs [outDir]  (CHROMIUM_PATH optional)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { createServer } from "vite";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(rootDir, "docs", "ui", "evidence", "mp-const-02");

const PAGE_HTML = `<!DOCTYPE html>
<html lang="en" data-theme="light" data-density="comfortable">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Constellation preview</title>
  <link rel="stylesheet" href="/src/ui2/ui-kit/tokens.css" />
  <link rel="stylesheet" href="/src/ui2/ui-kit/primitives.css" />
  <link rel="stylesheet" href="/src/ui2/shell/shell.css" />
  <link rel="stylesheet" href="/src/ui2/connections/connections.css" />
  <link rel="stylesheet" href="/src/ui2/constellation/constellation.css" />
</head>
<body>
  <div id="root"></div>
  <script type="module">
    import { createI18nController } from "/src/ui2/i18n/index.ts";
    import { createUi2Preferences } from "/src/ui2/shell/preferences.ts";
    import { mountUi2Shell } from "/src/ui2/shell/shell.ts";
    import { createUi2Pages } from "/src/ui2/shell/pages.ts";

    const params = new URLSearchParams(window.location.search);
    const wantedTheme = params.get("theme") === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", wantedTheme);
    const dataset = params.get("dataset") || "main";
    const state = params.get("state") || "normal";
    const kinds = ["decision", "fact", "concept", "question", "task", "entity", "event", "artifact"];
    const rels = ["about", "depends_on", "supports", "related_to", "part_of", "mentions", "supersedes"];

    const longIdTitles = [
      "Keputusan arsitektur penyimpanan lokal terenkripsi untuk catatan lintas proyek",
      "Rencana migrasi mesin perhitungan daftar material bangunan kayu dan baja ringan",
      "Pertanyaan terbuka mengenai sinkronisasi indeks pencarian setelah pembaruan besar",
      "Ringkasan jadwal perawatan kebun sayur organik dan kompos rumah tangga musiman",
      "Evaluasi perbandingan biaya pemasangan panel surya atap untuk kebutuhan listrik harian",
      "Catatan standar keamanan izin folder yang dibagikan pada sistem berkas Windows",
      "Pedoman penamaan topik dan proyek agar mudah dicari ulang oleh pemilik arsip",
      "Kesepakatan pembatasan kapasitas tautan pada tampilan peta besar agar tetap halus",
    ];
    const enTitles = [
      "Port the material estimator engine to Rust",
      "Keep raw archive snapshots immutable",
      "Vault unlock wraps storage key with owner passphrase",
      "Compost rotation schedule for raised beds",
      "Compare roof solar inverter quotes for spring",
      "Local folder approval stays separate from topic links",
      "Use plain language in default interface views",
      "Cap moving edge strokes on very large maps",
    ];

    function buildSynthetic(topicSpecs, targetEdges) {
      const nodes = [];
      const edges = [];
      const deg = new Map();
      const byTopic = new Map();

      for (const spec of topicSpecs) {
        const list = [];
        for (let i = 0; i < spec.count; i += 1) {
          const kind = kinds[(i + spec.seed) % kinds.length];
          const key = spec.slug + "/" + kind + "/item-" + String(i).padStart(4, "0");
          const baseTitle =
            i % 3 === 0
              ? longIdTitles[(i + spec.seed) % longIdTitles.length]
              : enTitles[(i + spec.seed) % enTitles.length];
          const title = baseTitle + " #" + (i + 1);
          const status = i > 0 && i % 19 === 0 ? "superseded" : "active";
          const node = {
            key,
            topic_slug: spec.slug,
            topic_name: spec.name,
            kind,
            title,
            summary: "Synthetic note " + (i + 1) + " in " + spec.name + ".",
            status,
            degree: 0,
          };
          nodes.push(node);
          list.push(key);
        }
        byTopic.set(spec.slug, list);
      }

      const seen = new Set();
      let added = 0;
      const totalNodes = nodes.length;
      for (const spec of topicSpecs) {
        const keys = byTopic.get(spec.slug);
        if (!keys || keys.length < 2) continue;
        const share = Math.max(1, Math.round((targetEdges * spec.count) / Math.max(1, totalNodes)));
        for (let e = 0; e < share && added < targetEdges; e += 1) {
          const fromIdx = (e * 7 + spec.seed) % keys.length;
          const hub = e % 3 === 0 ? (e % Math.min(8, keys.length)) : (fromIdx + 1 + (e % 5)) % keys.length;
          if (fromIdx === hub) continue;
          const from = keys[fromIdx];
          const to = keys[hub];
          const rel = rels[(e + spec.seed) % rels.length];
          const sig = from + "|" + rel + "|" + to;
          if (seen.has(sig)) continue;
          seen.add(sig);
          edges.push({ from_key: from, rel, to_key: to });
          deg.set(from, (deg.get(from) || 0) + 1);
          deg.set(to, (deg.get(to) || 0) + 1);
          added += 1;
        }
      }
      // Top up if rounding left any edges short.
      let cursor = 0;
      while (added < targetEdges && totalNodes >= 2 && cursor < targetEdges * 3) {
        const from = nodes[cursor % totalNodes].key;
        const to = nodes[(cursor * 13 + 5) % totalNodes].key;
        cursor += 1;
        if (from === to) continue;
        const rel = rels[cursor % rels.length];
        const sig = from + "|" + rel + "|" + to;
        if (seen.has(sig)) continue;
        seen.add(sig);
        edges.push({ from_key: from, rel, to_key: to });
        deg.set(from, (deg.get(from) || 0) + 1);
        deg.set(to, (deg.get(to) || 0) + 1);
        added += 1;
      }
      for (const node of nodes) {
        node.degree = deg.get(node.key) || 0;
      }
      const topics = topicSpecs.map((spec) => ({
        slug: spec.slug,
        name: spec.name,
        is_project: Boolean(spec.isProject),
        node_count: nodes.filter((n) => n.topic_slug === spec.slug && n.status === "active").length,
      }));
      return {
        topics,
        topics_truncated: false,
        topic_order: topicSpecs.map((s) => s.slug),
        nodes,
        edges,
        nodes_truncated: state === "cut-nodes",
        edges_truncated: state === "cut-edges",
        truncated: state === "cut-nodes" || state === "cut-edges",
        store_empty: false,
      };
    }

    function makeDataset() {
      if (state === "empty") {
        return {
          topics: [],
          topics_truncated: false,
          topic_order: [],
          nodes: [],
          edges: [],
          nodes_truncated: false,
          edges_truncated: false,
          truncated: false,
          store_empty: true,
        };
      }
      if (dataset === "uneven") {
        // 1 topic of 1,000 notes + 20 topics of 10 notes.
        const specs = [
          { slug: "arsitektur-utama", name: "Arsitektur Utama", count: 1000, seed: 1, isProject: true },
          ...Array.from({ length: 20 }, (_, i) => ({
            slug: "topik-kecil-" + String(i + 1).padStart(2, "0"),
            name: "Topik Kecil " + (i + 1),
            count: 10,
            seed: i + 3,
          })),
        ];
        return buildSynthetic(specs, 400);
      }
      if (dataset === "stress5k") {
        const specs = Array.from({ length: 10 }, (_, i) => ({
          slug: "cluster-" + String(i + 1).padStart(2, "0"),
          name: "Cluster " + (i + 1),
          count: 500,
          seed: i + 1,
          isProject: i < 3,
        }));
        return buildSynthetic(specs, 10000);
      }
      // Default: 10 topics, 1,200 notes, 400 links (including long Indonesian titles).
      const specs = [
        { slug: "sibambo", name: "Sibambo", count: 240, seed: 1, isProject: true },
        { slug: "abadika-core", name: "Abadika Core", count: 190, seed: 2, isProject: true },
        { slug: "kebun-rumah", name: "Kebun Rumah", count: 150, seed: 3 },
        { slug: "anggaran", name: "Anggaran Keluarga", count: 130, seed: 4 },
        { slug: "desain-ui", name: "Desain Antarmuka", count: 120, seed: 5, isProject: true },
        { slug: "energi-surya", name: "Energi Surya", count: 100, seed: 6 },
        { slug: "arsip-kerja", name: "Arsip Kerja", count: 90, seed: 7 },
        { slug: "catatan-baca", name: "Catatan Bacaan", count: 70, seed: 8 },
        { slug: "perjalanan", name: "Rencana Perjalanan", count: 60, seed: 9 },
        { slug: "kesehatan", name: "Kesehatan Harian", count: 50, seed: 10 },
      ];
      return buildSynthetic(specs, 400);
    }

    const fullData = makeDataset();
    window.__WP16_LOAD_START = performance.now();

    const detailFor = (key) => {
      const node = fullData.nodes.find((n) => n.key === key);
      if (!node) return null;
      const related = fullData.edges
        .filter((e) => e.from_key === key || e.to_key === key)
        .slice(0, 12)
        .map((e) => {
          const outgoing = e.from_key === key;
          const other = fullData.nodes.find((n) => n.key === (outgoing ? e.to_key : e.from_key));
          return {
            rel: e.rel,
            outgoing,
            other: { key: other.key, title: other.title, status: other.status },
            evidence: { source_count: 1, passage_count: 1, quotes: [] },
          };
        });
      return {
        key: node.key,
        topic_slug: node.topic_slug,
        topic_name: node.topic_name,
        kind: node.kind,
        title: node.title,
        summary: node.summary,
        body: "Synthetic detailed note body used strictly for visual evidence.",
        aliases: [],
        status: node.status,
        confidence: 0.9,
        asserted_by: "model",
        supersedes: null,
        superseded_by: null,
        relations: related,
        relations_truncated: false,
        revisions: [
          { rev: 1, op: "upsert", summary: node.summary, recorded_at_ms: 1796000000000, asserted_by: "model", is_current: true },
        ],
        evidence: { source_count: 2, passage_count: 3, quotes: ["Synthetic quote from a test conversation."] },
        updated_at_ms: 1796000000000,
        current_rev: 1,
        model_id: "claude-haiku-5.5",
      };
    };

    const invoke = async (command, args = {}) => {
      switch (command) {
        case "read_constellation": {
          if (args.topic) {
            const list = fullData.nodes.filter((n) => n.topic_slug === args.topic);
            const keys = new Set(list.map((n) => n.key));
            return {
              ...fullData,
              topic_order: [args.topic],
              nodes: list,
              edges: fullData.edges.filter((e) => keys.has(e.from_key) && keys.has(e.to_key)),
              nodes_truncated: false,
              edges_truncated: false,
              truncated: false,
            };
          }
          return fullData;
        }
        case "read_constellation_node":
          return detailFor(args.key);
        case "list_staged_generations":
          return [];
        case "resolve_curated_node_chats":
          return [];
        default:
          return undefined;
      }
    };

    const i18n = createI18nController({
      initialLocale: params.get("locale") || "en",
      storage: { getItem: () => null, setItem: () => {} },
    });
    const preferences = createUi2Preferences({
      storage: { getItem: () => null, setItem: () => {} },
    });
    preferences.set({ theme: wantedTheme });
    window.location.hash = "#ui2=" + encodeURIComponent("/constellation");
    mountUi2Shell(document.getElementById("root"), {
      onLock: () => {},
      i18n,
      preferences,
      pages: createUi2Pages({ invoke, clipboard: { writeText: async () => {} } }),
    });
  </script>
</body>
</html>`;

const previewPlugin = {
  name: "constellation-preview",
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      if ((req.url || "").split("?")[0] === "/__constellation.html") {
        const html = await server.transformIndexHtml(req.url, PAGE_HTML);
        res.statusCode = 200;
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(html);
        return;
      }
      next();
    });
  },
};

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

async function waitForMapReady(page) {
  await page.waitForSelector(".ui2-constellation-map:not([hidden]) canvas.ui2-constellation-canvas", {
    state: "visible",
    timeout: 60000,
  });
  // Allow two animation frames so initial canvas draw completes.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

async function measurePanZoom(page) {
  const box = await page.locator("canvas.ui2-constellation-canvas").boundingBox();
  if (!box) throw new Error("Canvas bounding box unavailable");
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  // Record RAF frame deltas during scripted wheel zoom + pointer drag pan.
  await page.evaluate(() => {
    window.__rafDeltas = [];
    window.__rafRunning = true;
    let last = performance.now();
    function loop(now) {
      if (!window.__rafRunning) return;
      window.__rafDeltas.push(now - last);
      last = now;
      requestAnimationFrame(loop);
    }
    requestAnimationFrame(loop);
  });

  // Zoom in 8 steps, pan across, zoom out 4 steps.
  await page.mouse.move(cx, cy);
  for (let i = 0; i < 8; i += 1) {
    await page.mouse.wheel(0, -140);
    await page.waitForTimeout(24);
  }
  await page.mouse.down();
  for (let i = 1; i <= 16; i += 1) {
    await page.mouse.move(cx + i * 10, cy + Math.sin(i * 0.4) * 30);
    await page.waitForTimeout(20);
  }
  await page.mouse.up();
  for (let i = 0; i < 4; i += 1) {
    await page.mouse.wheel(0, 140);
    await page.waitForTimeout(24);
  }

  const deltas = await page.evaluate(() => {
    window.__rafRunning = false;
    return window.__rafDeltas.slice(1);
  });

  // Measure hover redraws on the resting map.
  await page.waitForTimeout(220);
  await page.evaluate(() => {
    window.__hoverDeltas = [];
    window.__hoverRunning = true;
    let last = performance.now();
    function loop(now) {
      if (!window.__hoverRunning) return;
      window.__hoverDeltas.push(now - last);
      last = now;
      requestAnimationFrame(loop);
    }
    requestAnimationFrame(loop);
  });
  for (let i = 0; i < 12; i += 1) {
    await page.mouse.move(cx - 120 + i * 20, cy - 40 + (i % 3) * 30);
    await page.waitForTimeout(25);
  }
  const hoverDeltas = await page.evaluate(() => {
    window.__hoverRunning = false;
    return window.__hoverDeltas.slice(1);
  });

  return {
    samples: deltas.length,
    medianMs: Number(percentile(deltas, 0.5).toFixed(2)),
    p95Ms: Number(percentile(deltas, 0.95).toFixed(2)),
    p99Ms: Number(percentile(deltas, 0.99).toFixed(2)),
    maxMs: Number(Math.max(0, ...deltas).toFixed(2)),
    hoverP95Ms: Number(percentile(hoverDeltas, 0.95).toFixed(2)),
  };
}

const viewports = [
  { name: "wide", width: 1440, height: 900 },
  { name: "laptop", width: 1024, height: 720 },
  { name: "narrow", width: 390, height: 844 },
];

fs.mkdirSync(outDir, { recursive: true });
const server = await createServer({
  root: rootDir,
  plugins: [previewPlugin],
  server: { host: "127.0.0.1", port: 0, strictPort: false, watch: null, hmr: false },
  optimizeDeps: { entries: [], noDiscovery: true },
  logLevel: "error",
});
await server.listen();
const { port } = server.httpServer.address();
const base = `http://127.0.0.1:${port}/__constellation.html`;
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
});

const written = [];
const perf = {};
const shot = async (page, file) => {
  await page.screenshot({ path: path.join(outDir, file), fullPage: true });
  written.push(file);
};

async function openFresh(theme, locale, vp, query = "") {
  const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (error) => problems.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error" && !message.location().url.endsWith("/favicon.ico")) {
      problems.push(message.text());
    }
  });
  await page.goto(`${base}?theme=${theme}&locale=${locale}${query}`, {
    waitUntil: "domcontentloaded",
    timeout: 120000,
  });
  return { context, page, problems };
}

try {
  // 1. Matrix: light + dark, EN + ID, wide / laptop / narrow (1,200 notes / 400 links).
  for (const theme of ["light", "dark"]) {
    for (const locale of ["en", "id"]) {
      for (const vp of viewports) {
        const { context, page, problems } = await openFresh(theme, locale, vp);
        if (vp.name === "narrow") {
          await page.waitForSelector(".ui2-constellation-list-wrap .ui2-list-row", { timeout: 60000 });
          await shot(page, `list-${theme}-${locale}-${vp.name}.png`);
          await page.getByRole("radio", { name: /Map|Peta/ }).click();
          await waitForMapReady(page);
          await shot(page, `map-${theme}-${locale}-${vp.name}.png`);
        } else {
          await waitForMapReady(page);
          await shot(page, `map-${theme}-${locale}-${vp.name}.png`);
        }
        if (problems.length > 0) throw new Error(`Browser errors (${theme}/${locale}/${vp.name}): ${problems.join(" | ")}`);
        await context.close();
      }
    }
  }

  // 2. Zoom levels (far, middle on dense topic, close), search, Focus, aside, and List on wide light EN + ID.
  {
    const { context, page, problems } = await openFresh("light", "en", viewports[0]);
    const t0 = Date.now();
    await waitForMapReady(page);
    perf.open1200Ms = Date.now() - t0;
    await shot(page, "zoom-far-light-en-wide.png");

    // Pick dense topic "Sibambo" (240 notes) -> middle zoom check for label/dot avoidance.
    await page.locator('[data-ui2-chip="sibambo"]').click();
    await page.waitForTimeout(320);
    await shot(page, "zoom-middle-dense-light-en-wide.png");

    // Zoom in close via zoom-in button 5 times.
    for (let i = 0; i < 5; i += 1) {
      await page.locator('[data-ui2-map-control="zoom-in"]').click();
    }
    await page.waitForTimeout(260);
    await shot(page, "zoom-close-light-en-wide.png");

    // Search + Enter -> opens first match in aside, then enter Focus.
    await page.locator('[data-ui2-chip=""]').first().click(); // All topics
    await page.waitForTimeout(260);
    const searchInput = page.locator(".ui2-constellation-controls input.ui2-input");
    await searchInput.fill("Keputusan arsitektur");
    await page.waitForTimeout(160);
    await shot(page, "search-light-en-wide.png");
    await searchInput.press("Enter");
    await page.waitForSelector(".ui2-constellation-aside:not([hidden]) .ui2-tag", { timeout: 15000 });
    await page.waitForTimeout(260);
    await shot(page, "aside-light-en-wide.png");

    await page.locator('[data-ui2-control="focus-node"]').click();
    await page.waitForSelector('[data-ui2-control="focus-bar"]', { timeout: 10000 });
    await searchInput.fill("");
    await page.waitForTimeout(260);
    await shot(page, "focus-map-light-en-wide.png");

    await page.getByRole("radio", { name: "List" }).click();
    await page.waitForTimeout(150);
    await shot(page, "focus-list-light-en-wide.png");

    // Measure pan & zoom on 1,200 notes / 400 links.
    await page.locator('[data-ui2-control="focus-bar-exit"]').click();
    await searchInput.fill("");
    await page.getByRole("radio", { name: "Map" }).click();
    await waitForMapReady(page);
    perf.panZoom1200 = await measurePanZoom(page);

    if (problems.length > 0) throw new Error(`Browser errors (interactions): ${problems.join(" | ")}`);
    await context.close();
  }

  // 3. Indonesian dense middle zoom (verifying long Indonesian titles do not cover dots).
  {
    const { context, page, problems } = await openFresh("dark", "id", viewports[0]);
    await waitForMapReady(page);
    await page.locator('[data-ui2-chip="sibambo"]').click();
    await page.waitForTimeout(320);
    await shot(page, "zoom-middle-dense-dark-id-wide.png");
    if (problems.length > 0) throw new Error(`Browser errors (id dense): ${problems.join(" | ")}`);
    await context.close();
  }

  // 4. Uneven dataset (1 topic of 1,000 notes + 20 topics of 10 notes).
  {
    const { context, page, problems } = await openFresh("light", "en", viewports[0], "&dataset=uneven");
    await waitForMapReady(page);
    await shot(page, "uneven-1000-plus-20x10-light-en-wide.png");
    if (problems.length > 0) throw new Error(`Browser errors (uneven): ${problems.join(" | ")}`);
    await context.close();
  }

  // 5. Truncated states (notes cut, links cut) and empty state.
  for (const state of ["cut-nodes", "cut-edges", "empty"]) {
    const { context, page, problems } = await openFresh("light", "en", viewports[1], `&state=${state}`);
    if (state === "empty") {
      await page.waitForSelector(".ui2-empty", { timeout: 60000 });
    } else {
      await waitForMapReady(page);
    }
    await shot(page, `state-${state}-light-en-laptop.png`);
    if (problems.length > 0) throw new Error(`Browser errors (${state}): ${problems.join(" | ")}`);
    await context.close();
  }

  // 6. Stress pan/zoom measurement: 5,000 notes / 10,000 links (2,000-link moving cap).
  {
    const { context, page, problems } = await openFresh("light", "en", viewports[0], "&dataset=stress5k");
    const t0 = Date.now();
    await waitForMapReady(page);
    perf.open5000Ms = Date.now() - t0;
    perf.panZoom5000 = await measurePanZoom(page);
    if (problems.length > 0) throw new Error(`Browser errors (stress5k): ${problems.join(" | ")}`);
    await context.close();
  }
} finally {
  await browser.close();
  await server.close();
}

const report = { outDir, count: written.length, perf, files: written };
fs.writeFileSync(path.join(outDir, "measurements.json"), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report, null, 2));
