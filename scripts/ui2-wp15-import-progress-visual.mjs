// WP15: visual evidence for live import progress in the Archive Import dialog.
// Real UI2 shell, Archive page and Import dialog, mocked native layer, synthetic data only.
// Output: docs/ui/evidence/wp15-import-progress/.
// Usage: node scripts/ui2-wp15-import-progress-visual.mjs [outDir]  (CHROMIUM_PATH or UI2_PW_CHANNEL optional)
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { createServer } from "vite";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(rootDir, "docs", "ui", "evidence", "wp15-import-progress");

const HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Import progress preview</title>
</head>
<body>
  <div id="app"></div>
  <script type="module">
    import "/src/base.css";
    import "/src/ui2/ui-kit/tokens.css";
    import "/src/ui2/ui-kit/primitives.css";
    import { createI18nController } from "/src/ui2/i18n/index.ts";
    import { mountUi2Shell, ensureUi2Styles, createUi2Pages } from "/src/ui2/shell/entry.ts";
    import { createUi2Preferences, UI2_PREFERENCES_STORAGE_KEY } from "/src/ui2/shell/preferences.ts";

    const params = new URLSearchParams(location.search);
    const theme = params.get("theme") || "light";
    const locale = params.get("locale") || "en";
    const mode = params.get("mode") || "publishing";

    const hex = (n) => "src:v1:" + n.toString(16).padStart(64, "0");
    const summaries = [
      {
        id: hex(1), conversation_id: "syn-1", provider: "claude", title: "Designing a calm interface",
        source_url: "https://example.test/chat/1", conversation_date: "2026-11-10T10:00:00Z",
        date_source: "provider-updated", captured_at: "2026-11-10T10:00:00Z",
        message_count: 6, snapshot_count: 1, completeness: "complete", warnings: [],
      },
      {
        id: hex(2), conversation_id: "syn-2", provider: "chatgpt", title: "Weekly planning notes",
        source_url: "https://example.test/chat/2", conversation_date: "2026-11-08T10:00:00Z",
        date_source: "provider-updated", captured_at: "2026-11-08T10:00:00Z",
        message_count: 4, snapshot_count: 1, completeness: "complete", warnings: [],
      },
    ];

    let progressListener = null;
    const importProgress = (listener) => {
      progressListener = listener;
      return () => { if (progressListener === listener) progressListener = null; };
    };
    window.__emitProgress = (event) => { progressListener?.(event); };

    const invoke = async (command) => {
      switch (command) {
        case "list_conversations": return summaries;
        case "get_security_status": return { configured: true, locked: false, epoch: 1, retry_after_ms: 0, vault_mode: "encrypted" };
        case "pick_import_source":
          if (mode === "staging") {
            return { selections: [{ selection: "sel-1", label: "chatgpt-export-2026-12.zip" }] };
          }
          return {
            selections: [
              { selection: "sel-1", label: "claude-part-1.zip" },
              { selection: "sel-2", label: "claude-part-2.zip" },
              { selection: "sel-3", label: "claude-part-3.zip" },
              { selection: "sel-4", label: "claude-part-4.zip" },
              { selection: "sel-5", label: "claude-part-5.zip" },
            ],
          };
        case "inspect_import_source":
          return {
            provider: mode === "staging" ? "chatgpt" : "claude",
            kind: "zip",
            files: 42,
            bytes: 18 * 1024 * 1024,
            storedBytes: 0,
            candidates: [{ path: "conversations.json", bytes: 1 }],
            sourceToken: "synthetic-token",
          };
        case "start_import":
        case "start_import_batch":
          return new Promise(() => {});
        case "cancel_import":
          return true;
        default:
          return undefined;
      }
    };

    const stored = JSON.stringify({ theme });
    const preferences = createUi2Preferences({
      storage: { getItem: (k) => (k === UI2_PREFERENCES_STORAGE_KEY ? stored : null), setItem: () => {} },
    });
    const i18n = createI18nController({
      initialLocale: locale,
      storage: { getItem: () => null, setItem: () => {} },
    });
    location.hash = "#ui2=" + encodeURIComponent("/archive");
    await ensureUi2Styles();
    mountUi2Shell(document.getElementById("app"), {
      onLock() {},
      i18n,
      preferences,
      pages: createUi2Pages({ invoke, importProgress }),
    });
  </script>
</body>
</html>`;

const entryPlugin = {
  name: "wp15-import-progress-entry",
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      if (req.url?.split("?")[0] !== "/__wp15.html") return next();
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(await server.transformIndexHtml(req.url, HTML));
    });
  },
};

const viewports = {
  wide: { width: 1440, height: 900 },
  laptop: { width: 1024, height: 720 },
  narrow: { width: 390, height: 844 },
};

fs.mkdirSync(outDir, { recursive: true });
const server = await createServer({
  root: rootDir,
  plugins: [entryPlugin],
  server: { host: "127.0.0.1", port: 0, strictPort: false, watch: null, hmr: false },
  optimizeDeps: { entries: [], noDiscovery: true },
  logLevel: "error",
});
await server.listen();
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
  ...(process.env.UI2_PW_CHANNEL ? { channel: process.env.UI2_PW_CHANNEL } : {}),
});

const written = [];
try {
  const capture = async (name, theme, locale, size, mode, afterStart) => {
    const context = await browser.newContext({
      viewport: viewports[size],
      colorScheme: theme,
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (msg) => {
      if (msg.type() === "error" && !msg.location().url.endsWith("/favicon.ico")) {
        errors.push(msg.text());
      }
    });
    await page.goto(`${origin}/__wp15.html?theme=${theme}&locale=${locale}&mode=${mode}`, {
      waitUntil: "domcontentloaded",
      timeout: 120000,
    });
    await page.waitForSelector("button.ui2-list-row", { timeout: 60000 });
    await page.locator('button[aria-haspopup="dialog"]').click();
    await page.waitForSelector(".ui2-imp");
    if (mode !== "staging") {
      await page.locator('.ui2-imp [data-ui2-import-kind="claude"]').click();
    }
    await page.locator(".ui2-imp [data-ui2-import-pick]").click();
    await page.waitForSelector(".ui2-imp .ui2-imp-picked");
    await page.locator(".ui2-imp button.ui2-btn-primary").click();
    await page.waitForSelector('.ui2-imp input[type="password"]');
    await page.locator('.ui2-imp input[type="password"]').fill("synthetic");
    await page.locator(".ui2-imp button.ui2-btn-primary").click();
    await page.waitForSelector('.ui2-imp .ui2-imp-text[role="status"]');
    await afterStart(page);

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.deepEqual(errors, [], `errors for ${name}`);
    assert.ok(overflow <= 0, `horizontal overflow for ${name}: ${overflow}`);
    const file = `${name}.png`;
    await page.screenshot({ path: path.join(outDir, file) });
    written.push(file);
    await context.close();
  };

  for (const theme of ["light", "dark"]) {
    for (const locale of ["en", "id"]) {
      for (const size of Object.keys(viewports)) {
        await capture(`import-progress-publishing-${theme}-${locale}-${size}`, theme, locale, size, "publishing", async (page) => {
          await page.evaluate(() => window.__emitProgress({ phase: "publishing", done: 1240, total: 2729, file: 2, files: 5 }));
          await page.waitForSelector(".ui2-imp [data-ui2-import-progress-tag]:not([hidden])");
        });
      }
      await capture(`import-progress-staging-${theme}-${locale}-laptop`, theme, locale, "laptop", "staging", async (page) => {
        await page.evaluate(() => window.__emitProgress({ phase: "staging", done: 640, total: null }));
        await page.waitForSelector(".ui2-imp [data-ui2-import-progress-tag]:not([hidden])");
      });
      await capture(`import-progress-stopping-${theme}-${locale}-laptop`, theme, locale, "laptop", "publishing", async (page) => {
        await page.evaluate(() => window.__emitProgress({ phase: "publishing", done: 1240, total: 2729, file: 2, files: 5 }));
        await page.locator(".ui2-imp > .ui2-row-flex button").last().click();
        await page.waitForSelector(".ui2-imp button:disabled");
      });
    }
  }
} finally {
  await browser.close();
  await server.close();
}

console.log(JSON.stringify({ outDir: path.relative(rootDir, outDir), count: written.length, files: written }, null, 2));
