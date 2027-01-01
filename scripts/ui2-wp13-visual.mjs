// Visual evidence for MP-WP13: the idle lock row in Settings and the
// "Sharing could not start" notice in Connections. Real UI2 shell, mocked native layer, synthetic data only.
// Output: docs/ui/evidence/wp13/.
// Usage: node scripts/ui2-wp13-visual.mjs [outDir]  (CHROMIUM_PATH optional)
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { createServer } from "vite";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(rootDir, "docs", "ui", "evidence", "wp13");

const HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /></head>
<body><div id="app"></div>
<script type="module">
  import "/src/base.css";
  import "/src/ui2/ui-kit/tokens.css";
  import "/src/ui2/ui-kit/primitives.css";
  import { createI18nController } from "/src/ui2/i18n/index.ts";
  import { mountUi2Shell, ensureUi2Styles, createUi2Pages } from "/src/ui2/shell/entry.ts";
  import { createUi2Preferences, UI2_PREFERENCES_STORAGE_KEY } from "/src/ui2/shell/preferences.ts";
  const params = new URLSearchParams(location.search);
  const invoke = async (command, args) => {
    switch (command) {
      case "get_security_status": return { configured: true, locked: false, epoch: 1, retry_after_ms: 0, vault_mode: "encrypted" };
      case "get_archive_index_stats": return { sources: 12, revisions: 34, chunks: 56, generation: 1, inserted_revisions: 0 };
      case "get_auto_lock_settings": return { lock_with_windows: true, idle_minutes: Number(params.get("idle") ?? 30) };
      case "get_local_mcp_status": return { running: false, endpoint: "x", wanted: true };
      case "list_local_mcp_clients": return [];
      case "get_autostart": return { enabled: false };
      default: return undefined;
    }
  };
  const stored = JSON.stringify({ theme: params.get("theme") });
  const preferences = createUi2Preferences({ storage: { getItem: (k) => (k === UI2_PREFERENCES_STORAGE_KEY ? stored : null), setItem: () => {} } });
  const i18n = createI18nController({ initialLocale: params.get("locale"), storage: { getItem: () => null, setItem: () => {} } });
  location.hash = "#ui2=" + encodeURIComponent(params.get("page"));
  await ensureUi2Styles();
  mountUi2Shell(document.getElementById("app"), { onLock() {}, i18n, preferences, pages: createUi2Pages({ invoke }) });
</script></body></html>`;

const entryPlugin = {
  name: "wp13-entry",
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      if (req.url?.split("?")[0] !== "/__wp13.html") return next();
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(await server.transformIndexHtml(req.url, HTML));
    });
  },
};

const viewports = {
  wide: { width: 1280, height: 840 },
  laptop: { width: 1024, height: 768 },
  narrow: { width: 390, height: 800 },
};

fs.mkdirSync(outDir, { recursive: true });
const server = await createServer({ root: rootDir, optimizeDeps: { entries: ["index.html"] }, plugins: [entryPlugin], server: { host: "127.0.0.1", port: 0, watch: null, hmr: false }, logLevel: "error" });
await server.listen();
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
let written = 0;
try {
  const shot = async (name, theme, locale, size, query, target) => {
    const context = await browser.newContext({ viewport: viewports[size], colorScheme: theme, reducedMotion: "reduce" });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${origin}/__wp13.html?theme=${theme}&locale=${locale}&${query}`, { waitUntil: "networkidle", timeout: 120_000 });
    const element = target(page);
    await element.waitFor();
    await element.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.deepEqual(errors, [], name);
    assert.ok(overflow <= 0, `horizontal overflow ${name}`);
    await page.screenshot({ path: path.join(outDir, `${name}.png`) });
    written++;
    await context.close();
  };
  const idle = (page) => page.locator('[data-ui2-control="idle-lock"]');
  const notice = (page) => page.getByText(/Sharing could not start|Berbagi tidak bisa dimulai/);
  for (const theme of ["light", "dark"]) {
    for (const locale of ["en", "id"]) {
      for (const size of Object.keys(viewports)) {
        await shot(`settings-30-${theme}-${locale}-${size}`, theme, locale, size, "page=/settings&idle=30", idle);
        await shot(`connections-failed-${theme}-${locale}-${size}`, theme, locale, size, "page=/connections", notice);
      }
      await shot(`settings-never-${theme}-${locale}-laptop`, theme, locale, "laptop", "page=/settings&idle=0", idle);
    }
  }
} finally {
  await browser.close();
  await server.close();
}
console.log(`WP13 evidence: ${written} screenshots -> ${path.relative(rootDir, outDir)}`);
