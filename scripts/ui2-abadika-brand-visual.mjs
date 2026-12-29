// Visual evidence for the Abadika brand (palette, sidebar header, gate and popup
// logo). Real shell, gate and popup with synthetic data and no native layer; the
// Settings and Connections pages come from their own visual scripts, run into a
// temporary folder so their evidence is not touched.
// Output: docs/ui/evidence/abadika-brand/.
// Usage: node scripts/ui2-abadika-brand-visual.mjs [outDir]  (CHROMIUM_PATH optional)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { createServer } from "vite";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(rootDir, "docs", "ui", "evidence", "abadika-brand");

const HTML = `<!doctype html>
<html lang="en" data-theme="light" data-density="comfortable">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /></head>
<body><div id="app"></div>
<script type="module">
  import "/src/base.css";
  import "/src/ui2/ui-kit/tokens.css";
  import "/src/ui2/ui-kit/primitives.css";
  import "/src/ui2/security/gate.css";
  import { createI18nController } from "/src/ui2/i18n/index.ts";
  const params = new URLSearchParams(location.search);
  document.documentElement.dataset.theme = params.get("theme");
  const i18n = createI18nController({ initialLocale: params.get("locale"), storage: { getItem: () => null, setItem: () => {} } });
  const root = document.getElementById("app");
  if (params.get("view") === "gate") {
    const { mountSecurityGate } = await import("/src/security.ts");
    const invoke = async () => ({ configured: true, locked: true, epoch: 0, retry_after_ms: 0 });
    await mountSecurityGate({ root, invoke, i18n, onUnlocked() {} });
  } else {
    const { mountUi2Shell, ensureUi2Styles } = await import("/src/ui2/shell/entry.ts");
    await ensureUi2Styles();
    mountUi2Shell(root, { i18n, onLock() {} });
  }
  window.__ready = true;
</script></body></html>`;

const entryPlugin = {
  name: "abadika-brand-entry",
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      if (req.url?.split("?")[0] !== "/__brand.html") return next();
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(await server.transformIndexHtml(req.url, HTML));
    });
  },
};

function popupChrome(locale) {
  window.chrome = {
    i18n: { getUILanguage: () => locale },
    runtime: {
      sendMessage: async (message) => message.type === "auto-saving-state"
        ? { providers: { chatgpt: true, claude: false, gemini: true }, statusByProvider: { chatgpt: { state: "saved", messageCount: 12 }, gemini: { state: "locked" } } }
        : { job: null },
    },
    permissions: { request: async () => true },
    storage: { onChanged: { addListener() {} } },
    tabs: { query: async () => [] },
    scripting: {},
  };
}

const viewports = {
  wide: { width: 1280, height: 840 },
  laptop: { width: 1024, height: 768 },
  narrow: { width: 390, height: 800 },
};

fs.mkdirSync(outDir, { recursive: true });
const server = await createServer({ root: rootDir, plugins: [entryPlugin], server: { host: "127.0.0.1", port: 0, watch: null, hmr: false }, logLevel: "error" });
await server.listen();
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
let written = 0;
try {
  const open = async (view, theme, locale, viewport) => {
    const context = await browser.newContext({ viewport: viewports[viewport], colorScheme: theme, reducedMotion: "reduce" });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${origin}/__brand.html?view=${view}&theme=${theme}&locale=${locale}`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => window.__ready === true);
    return { context, page, errors };
  };
  const shot = async ({ context, page, errors }, name) => {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.deepEqual(errors, [], name);
    assert.ok(overflow <= 0, `horizontal overflow ${name}`);
    await page.screenshot({ path: path.join(outDir, `${name}.png`) });
    written++;
    await context.close();
  };

  for (const theme of ["light", "dark"]) {
    for (const locale of ["en", "id"]) {
      for (const size of Object.keys(viewports)) {
        await shot(await open("shell", theme, locale, size), `shell-${theme}-${locale}-${size}`);
      }
    }
    const collapsed = await open("shell", theme, "en", "wide");
    await collapsed.page.locator('[data-ui2-control="sidebar"]').click();
    assert.equal(await collapsed.page.locator(".ui2-shell-brand-name").isVisible(), false);
    await shot(collapsed, `shell-collapsed-${theme}-en-wide`);

    // Collapsed on wide, then narrowed: the drawer still shows the name.
    const drawer = await open("shell", theme, "en", "wide");
    await drawer.page.locator('[data-ui2-control="sidebar"]').click();
    await drawer.page.setViewportSize(viewports.narrow);
    await drawer.page.locator('[data-ui2-control="sidebar"]').click();
    await drawer.page.waitForFunction(() => document.querySelector(".ui2-shell-sidebar").getBoundingClientRect().left === 0);
    assert.equal(await drawer.page.locator(".ui2-shell-brand-name").isVisible(), true);
    await shot(drawer, `drawer-${theme}-en-narrow`);

    await shot(await open("gate", theme, "en", "laptop"), `gate-${theme}-en-laptop`);

    const context = await browser.newContext({ viewport: { width: 352, height: 600 }, colorScheme: theme });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(popupChrome, "en-US");
    await page.goto(`${origin}/extension/popup.html`, { waitUntil: "load" });
    await page.waitForSelector("#auto-status-gemini[data-tone]");
    await page.screenshot({ path: path.join(outDir, `popup-${theme}-en.png`), fullPage: true });
    assert.deepEqual(errors, [], "popup");
    written++;
    await context.close();
  }
} finally {
  await browser.close();
  await server.close();
}

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "abadika-brand-"));
try {
  for (const [name, script] of [["settings", "ui2-settings-visual.mjs"], ["connections", "ui2-wp09-9-visual.mjs"]]) {
    const target = path.join(temporary, name);
    const run = spawnSync(process.execPath, [path.join(rootDir, "scripts", script), target], { cwd: rootDir, stdio: "inherit" });
    assert.equal(run.status, 0, `${script} failed`);
    for (const theme of ["light", "dark"]) {
      const file = `${name}-${theme}-en-wide.png`;
      fs.copyFileSync(path.join(target, file), path.join(outDir, file));
      written++;
    }
  }
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
console.log(`Abadika brand evidence: ${written} screenshots -> ${path.relative(rootDir, outDir)}`);
