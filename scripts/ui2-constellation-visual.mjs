// MP-CONST-02 (WP16): visual evidence & scripted pan/zoom/layout measurements for the
// zoomable Constellation page, rendered inside the real UI2 shell (real tokens,
// primitives, shell CSS) with a mocked native layer and synthetic realistic data only.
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
    import { computeMapLayout } from "/src/ui2/constellation/map/layout.ts";
    import { computeZoomLimits, fitBounds, worldToScreen } from "/src/ui2/constellation/map/camera.ts";
    import {
      buildRealisticConstellationFixture,
      buildUnevenConstellationFixture,
      buildStress5kConstellationFixture,
    } from "/test/fixtures/constellation-realistic.ts";

    const params = new URLSearchParams(window.location.search);
    const wantedTheme = params.get("theme") === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", wantedTheme);
    const dataset = params.get("dataset") || "main";
    const state = params.get("state") || "normal";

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
      if (dataset === "uneven") return buildUnevenConstellationFixture();
      if (dataset === "stress5k") return buildStress5kConstellationFixture();
      return buildRealisticConstellationFixture({
        nodesTruncated: state === "cut-nodes",
        edgesTruncated: state === "cut-edges",
      });
    }

    const fullData = makeDataset();
    window.__WP16_LOAD_START = performance.now();

    // Preview-only helper to inspect deterministic layout geometry and locate hubs for scripted hover/click.
    window.__WP16_HELPERS = {
      computeMetrics() {
        const layout = computeMapLayout(fullData);
        const pct = (arr, p) => {
          const s = [...arr].sort((a, b) => a - b);
          return s[Math.min(s.length - 1, Math.floor(s.length * p))] || 0;
        };
        const byTopic = new Map();
        for (const n of layout.nodes) {
          if (!byTopic.has(n.topicSlug)) byTopic.set(n.topicSlug, []);
          byTopic.get(n.topicSlug).push(n);
        }
        const nns = [];
        for (const list of byTopic.values()) {
          if (list.length < 2) continue;
          for (let i = 0; i < list.length; i += 1) {
            let best = Infinity;
            for (let j = 0; j < list.length; j += 1) {
              if (i === j) continue;
              const d = Math.hypot(list[i].x - list[j].x, list[i].y - list[j].y);
              if (d < best) best = d;
            }
            nns.push(best);
          }
        }
        const typical = pct(nns, 0.5);
        const p05 = pct(nns, 0.05);
        const edgeLens = layout.edges.map((e) =>
          Math.hypot(
            layout.nodes[e.toIndex].x - layout.nodes[e.fromIndex].x,
            layout.nodes[e.toIndex].y - layout.nodes[e.fromIndex].y,
          ),
        );
        const ccw = (ax, ay, bx, by, cx, cy) => (cy - ay) * (bx - ax) > (by - ay) * (cx - ax);
        const segCross = (ax, ay, bx, by, cx, cy, dx, dy) =>
          ccw(ax, ay, cx, cy, dx, dy) !== ccw(bx, by, cx, cy, dx, dy) &&
          ccw(ax, ay, bx, by, cx, cy) !== ccw(ax, ay, bx, by, dx, dy);
        let crossings = 0;
        for (let i = 0; i < layout.edges.length; i += 1) {
          const e1 = layout.edges[i];
          const a = layout.nodes[e1.fromIndex];
          const b = layout.nodes[e1.toIndex];
          for (let j = i + 1; j < layout.edges.length; j += 1) {
            const e2 = layout.edges[j];
            if (
              e1.fromIndex === e2.fromIndex ||
              e1.fromIndex === e2.toIndex ||
              e1.toIndex === e2.fromIndex ||
              e1.toIndex === e2.toIndex
            ) {
              continue;
            }
            const c = layout.nodes[e2.fromIndex];
            const d = layout.nodes[e2.toIndex];
            if (segCross(a.x, a.y, b.x, b.y, c.x, c.y, d.x, d.y)) crossings += 1;
          }
        }
        const tStats = layout.topics.map((t) => {
          const list = byTopic.get(t.slug);
          const cx = list.reduce((s, n) => s + n.x, 0) / list.length;
          const cy = list.reduce((s, n) => s + n.y, 0) / list.length;
          const r98 = pct(list.map((n) => Math.hypot(n.x - cx, n.y - cy)), 0.98);
          return { cx, cy, r98 };
        });
        const gapRatios = tStats.map((a, i) => {
          let minGap = Infinity;
          for (let j = 0; j < tStats.length; j += 1) {
            if (i === j) continue;
            const b = tStats[j];
            const gap = Math.hypot(a.cx - b.cx, a.cy - b.cy) - a.r98 - b.r98;
            if (gap < minGap) minGap = gap;
          }
          return minGap / a.r98;
        });
        const xs = layout.nodes.map((n) => n.x);
        const ys = layout.nodes.map((n) => n.y);
        const aspect = (Math.max(...xs) - Math.min(...xs)) / Math.max(1, Math.max(...ys) - Math.min(...ys));
        return {
          nodes: layout.nodes.length,
          edges: layout.edges.length,
          typicalSpacing: Number(typical.toFixed(2)),
          medLinkOverTypical: Number((pct(edgeLens, 0.5) / typical).toFixed(2)),
          p95LinkOverTypical: Number((pct(edgeLens, 0.95) / typical).toFixed(2)),
          crossings,
          p05SpacingOverTypical: Number((p05 / typical).toFixed(2)),
          medGapOverRadius: Number(pct(gapRatios, 0.5).toFixed(2)),
          widthOverHeight: Number(aspect.toFixed(2)),
        };
      },
      // Where a topic sits on the fitted map, and the zoom factor that makes it
      // "share" of the shorter side of the map.
      topicAim(canvasRect, slug, share) {
        const layout = computeMapLayout(fullData);
        const vp = { width: canvasRect.width, height: canvasRect.height };
        const cam = fitBounds(layout.bounds, vp, computeZoomLimits(layout.bounds, vp));
        const topic = layout.topicBySlug.get(slug);
        const pt = worldToScreen(cam, vp, topic.x, topic.y);
        return {
          x: canvasRect.x + pt.x,
          y: canvasRect.y + pt.y,
          factor: (share * Math.min(vp.width, vp.height)) / (topic.radius * cam.zoom),
        };
      },
      screenPointsOfHubs(canvasRect, count) {
        const layout = computeMapLayout(fullData);
        const vp = { width: canvasRect.width, height: canvasRect.height };
        const cam = fitBounds(layout.bounds, vp, computeZoomLimits(layout.bounds, vp));
        return layout.nodes
          .slice()
          .sort((a, b) => b.degree - a.degree)
          .slice(0, count)
          .map((n) => worldToScreen(cam, vp, n.x, n.y))
          .map((p) => ({ x: canvasRect.x + p.x, y: canvasRect.y + p.y }));
      },
      screenPointOfTopHub(canvasRect, topicSlug = null) {
        const layout = computeMapLayout(fullData);
        const pool = topicSlug
          ? layout.nodes.filter((n) => n.topicSlug === topicSlug)
          : layout.nodes;
        const hub = pool.slice().sort((a, b) => b.degree - a.degree)[0];
        if (!hub) return null;
        const vp = { width: canvasRect.width, height: canvasRect.height };
        const limits = computeZoomLimits(layout.bounds, vp);
        const cam = fitBounds(layout.bounds, vp, limits);
        const pt = worldToScreen(cam, vp, hub.x, hub.y);
        return {
          key: hub.key,
          title: hub.title,
          degree: hub.degree,
          x: canvasRect.x + pt.x,
          y: canvasRect.y + pt.y,
        };
      },
    };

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
  // Wait past the 300 ms first-open fade-in so screenshots show full settled opacity.
  await page.waitForTimeout(380);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

async function measureViewportFit(page) {
  return page.evaluate(() => {
    const col = document.querySelector(".ui2-shell-main-column");
    const map = document.querySelector(".ui2-constellation-map");
    const rect = map ? map.getBoundingClientRect() : null;
    const topicsEl = document.querySelector(".ui2-constellation-topics .ui2-chip-group");
    const topicChips = topicsEl ? [...topicsEl.querySelectorAll("button")] : [];
    const topicTops = new Set(topicChips.map((b) => Math.round(b.getBoundingClientRect().top)));
    return {
      viewportW: window.innerWidth,
      viewportH: window.innerHeight,
      mapW: rect ? Math.round(rect.width) : 0,
      mapH: rect ? Math.round(rect.height) : 0,
      mapBottom: rect ? Math.round(rect.bottom) : 0,
      allMapOnScreen: rect ? rect.bottom <= window.innerHeight + 1 : false,
      mainColumnNeedsScroll: col ? col.scrollHeight > col.clientHeight + 2 : false,
      topicRowsCount: topicTops.size,
    };
  });
}

async function measurePanZoom(page) {
  const box = await page.locator("canvas.ui2-constellation-canvas").boundingBox();
  if (!box) throw new Error("Canvas bounding box unavailable");
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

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

  return {
    samples: deltas.length,
    medianMs: Number(percentile(deltas, 0.5).toFixed(2)),
    p95Ms: Number(percentile(deltas, 0.95).toFixed(2)),
    p99Ms: Number(percentile(deltas, 0.99).toFixed(2)),
    maxMs: Number(Math.max(0, ...deltas).toFixed(2)),
  };
}

/** Frame times while the pointer rests on one hub after another on a resting map. */
async function measureHover(page) {
  await page.waitForTimeout(2500);
  const box = await page.locator("canvas.ui2-constellation-canvas").boundingBox();
  const points = await page.evaluate((rect) => window.__WP16_HELPERS.screenPointsOfHubs(rect, 10), box);
  const deltas = [];
  for (const point of points) {
    await page.mouse.move(point.x, point.y);
    await page.evaluate(() => {
      window.__hover = [];
      window.__hoverRunning = true;
      let last = performance.now();
      const loop = (now) => {
        if (!window.__hoverRunning) return;
        window.__hover.push(now - last);
        last = now;
        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
    });
    await page.waitForTimeout(330);
    await page.mouse.move(box.x + 3, box.y + 3);
    await page.waitForTimeout(250);
    deltas.push(
      ...(await page.evaluate(() => {
        window.__hoverRunning = false;
        return window.__hover.slice(1);
      })),
    );
  }
  return {
    samples: deltas.length,
    medianMs: Number(percentile(deltas, 0.5).toFixed(2)),
    p95Ms: Number(percentile(deltas, 0.95).toFixed(2)),
    maxMs: Number(Math.max(0, ...deltas).toFixed(2)),
  };
}

const viewports = [
  { name: "wide", width: 1440, height: 900 },
  { name: "laptop", width: 1280, height: 720 },
  { name: "narrow", width: 390, height: 844 },
  { name: "full-hd", width: 1920, height: 1080 },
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
const viewportFit = {};
let layoutMetrics = null;

const shot = async (page, file) => {
  await page.screenshot({ path: path.join(outDir, file), fullPage: false });
  written.push(file);
};

async function openFresh(theme, locale, vp, query = "", deviceScaleFactor = 1) {
  const context = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    deviceScaleFactor,
  });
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
  if (process.env.ONLY_HOVER) {
    const { context, page } = await openFresh("dark", "en", viewports[0], "&dataset=stress5k");
    await waitForMapReady(page);
    console.log("hover5000", JSON.stringify(await measureHover(page)));
    await context.close();
    await browser.close();
    await server.close();
    process.exit(0);
  }

  // 1. The open map: themes, window sizes and languages.
  const open = [
    ["dark", "en", "wide"],
    ["light", "en", "wide"],
    ["dark", "en", "laptop"],
    ["light", "id", "laptop"],
    ["dark", "en", "full-hd"],
    ["light", "id", "narrow"],
  ];
  for (const [theme, locale, name] of open) {
    const vp = viewports.find((v) => v.name === name);
    const { context, page, problems } = await openFresh(theme, locale, vp);
    if (name === "narrow") {
      await page.waitForSelector(".ui2-constellation-list-wrap .ui2-list-row", { timeout: 60000 });
      await shot(page, `list-${theme}-${locale}-${name}.png`);
      await page.getByRole("radio", { name: /Map|Peta/ }).click();
    }
    await waitForMapReady(page);
    if (theme === "dark" && locale === "en") {
      viewportFit[name] = await measureViewportFit(page);
      layoutMetrics ??= await page.evaluate(() => window.__WP16_HELPERS.computeMetrics());
    }
    await shot(page, `map-${theme}-${locale}-${name}.png`);
    if (problems.length > 0) throw new Error(`Browser errors (${theme}/${locale}/${name}): ${problems.join(" | ")}`);
    await context.close();
  }

  // 2. The title levels without hovering. `share` is the topic radius as a share of the map's height.
  const zoomToTopic = async (page, slug, share) => {
    const box = await page.locator("canvas.ui2-constellation-canvas").boundingBox();
    const aim = await page.evaluate(
      ([rect, topic, s]) => window.__WP16_HELPERS.topicAim(rect, topic, s),
      [box, slug, share],
    );
    await page.mouse.move(aim.x, aim.y);
    let left = Math.log(aim.factor) / 0.0015;
    while (left > 1) {
      const step = Math.min(190, left);
      await page.mouse.wheel(0, -step);
      left -= step;
      await page.waitForTimeout(30);
    }
    // Bring the topic to the middle of the map.
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 });
    await page.mouse.up();
    await page.mouse.move(4, 4);
    await page.waitForTimeout(420);
  };
  const levels = [
    ["dark", "dense", "sibambo", "half-to-subtopics", 0.345],
    ["dark", "dense", "sibambo", "subtopics", 0.43],
    ["dark", "dense", "sibambo", "half-to-notes", 0.72],
    ["dark", "dense", "sibambo", "notes", 1.0],
    ["dark", "loose", "kesehatan", "notes", 0.8],
    ["light", "dense", "sibambo", "subtopics", 0.43],
    ["light", "dense", "sibambo", "half-to-notes", 0.72],
  ];
  for (const [theme, kind, slug, name, share] of levels) {
    const { context, page, problems } = await openFresh(theme, "en", viewports[0]);
    await waitForMapReady(page);
    await zoomToTopic(page, slug, share);
    await shot(page, `level-${kind}-${name}-${theme}.png`);
    if (problems.length > 0) throw new Error(`Browser errors (levels): ${problems.join(" | ")}`);
    await context.close();
  }

  // 3. One topic chosen, hub hovered, hub selected and Focus.
  for (const theme of ["dark", "light"]) {
    const { context, page, problems } = await openFresh(theme, "en", viewports[0]);
    await waitForMapReady(page);
    if (theme === "dark") {
      await page.locator(".ui2-constellation-topics button", { hasText: "Sibambo" }).click();
      await page.mouse.move(4, 4);
      await page.waitForTimeout(600);
      await shot(page, `topic-chosen-${theme}.png`);
      await page.locator(".ui2-constellation-topics button", { hasText: "All topics" }).click();
      await page.waitForTimeout(600);
    }
    const canvasBox = await page.locator("canvas.ui2-constellation-canvas").boundingBox();
    const hubPt = await page.evaluate(
      (rect) => window.__WP16_HELPERS.screenPointOfTopHub(rect, "sibambo"),
      canvasBox,
    );
    if (theme === "dark") {
      await page.mouse.move(hubPt.x, hubPt.y);
      await page.waitForTimeout(400);
      await shot(page, `hover-${theme}.png`);
    }
    await page.mouse.click(hubPt.x, hubPt.y);
    await page.waitForSelector(".ui2-constellation-aside:not([hidden]) .ui2-tag", { timeout: 15000 });
    await page.mouse.move(4, 4);
    await page.waitForTimeout(400);
    await shot(page, `selected-${theme}.png`);

    await page.locator('[data-ui2-control="focus-node"]').click();
    await page.waitForSelector('[data-ui2-control="focus-bar"]', { timeout: 10000 });
    await page.mouse.move(4, 4);
    await page.waitForTimeout(520);
    await shot(page, `focus-1-step-${theme}.png`);
    if (theme === "dark") {
      await page.locator('[data-ui2-control="focus-bar"]').getByRole("radio", { name: "2 steps" }).click();
      await page.mouse.move(4, 4);
      await page.waitForTimeout(520);
      await shot(page, `focus-2-steps-${theme}.png`);
    }
    await page.locator('[data-ui2-control="focus-bar-exit"]').click();
    await page.keyboard.press("Escape");
    await page.locator('[data-ui2-map-control="fit-all"]').click();
    await page.waitForTimeout(400);
    if (theme === "light") perf.panZoom1200 = await measurePanZoom(page);
    if (problems.length > 0) throw new Error(`Browser errors (${theme} interactions): ${problems.join(" | ")}`);
    await context.close();
  }

  // 4. Real 150% display scaling (not Playwright's emulation, which misreports the
  //    canvas device pixels).
  const scaled = await chromium.launch({
    headless: true,
    args: ["--force-device-scale-factor=1.5", "--window-size=1440,900"],
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
  });
  try {
    for (const [theme, name, slug, share] of [["dark", "open", null, 0], ["light", "subtopics", "sibambo", 0.43]]) {
      const context = await scaled.newContext({ viewport: null });
      const page = await context.newPage();
      await page.goto(`${base}?theme=${theme}&locale=id`, { waitUntil: "domcontentloaded", timeout: 120000 });
      await waitForMapReady(page);
      if (slug) await zoomToTopic(page, slug, share);
      await shot(page, `scale150-${name}-${theme}.png`);
      await context.close();
    }
  } finally {
    await scaled.close();
  }

  // 4. Uneven dataset (1 topic of 1,000 notes + 20 topics of 10 notes).
  {
    const { context, page, problems } = await openFresh("dark", "en", viewports[0], "&dataset=uneven");
    await waitForMapReady(page);
    await shot(page, "uneven-1000-plus-20x10-dark-en-wide.png");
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

  // 6. Stress pan/zoom measurement: 5,000 notes / 10,000 links.
  {
    const { context, page, problems } = await openFresh("dark", "en", viewports[0], "&dataset=stress5k");
    const t0 = Date.now();
    await waitForMapReady(page);
    perf.open5000Ms = Date.now() - t0;
    perf.panZoom5000 = await measurePanZoom(page);
    perf.hover5000 = await measureHover(page);
    if (problems.length > 0) throw new Error(`Browser errors (stress5k): ${problems.join(" | ")}`);
    await context.close();
  }
} finally {
  await browser.close();
  await server.close();
}

const report = { outDir, count: written.length, viewportFit, layoutMetrics, perf, files: written };
fs.writeFileSync(path.join(outDir, "measurements.json"), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report, null, 2));
