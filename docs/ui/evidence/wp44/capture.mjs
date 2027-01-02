// MP-WP44 evidence: pictures of the living map with the shared fixture, taken from
// the views of the visual reference. Usage, from the repository root:
// node docs/ui/evidence/wp44/capture.mjs
import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../..");
const refDir = join(root, "docs/ui/evidence/living-constellation/shots");
const require = createRequire(join(root, "package.json"));
const { chromium } = require("@playwright/test");
const { createServer } = await import("vite");
const out = join(here, "shots");
mkdirSync(out, { recursive: true });

const server = await createServer({ root, logLevel: "warn", server: { port: 5198, strictPort: false } });
await server.listen();
const base = `${server.resolvedUrls.local[0]}docs/ui/evidence/wp44/harness.html`;
const browser = await chromium.launch({
  channel: "msedge",
  headless: true,
  args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"],
});
const errors = [];

async function open(query, size = { width: 1440, height: 860 }) {
  const context = await browser.newContext({ viewport: size });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error" || message.type() === "warning") errors.push(message.text()); });
  await page.goto(`${base}?${query}`);
  await page.waitForSelector(".ui2-living-stage canvas", { state: "attached", timeout: 60_000 });
  await page.waitForTimeout(2600);
  return page;
}

const shot = (page, name) => page.screenshot({ path: join(out, `${name}.jpg`), type: "jpeg", quality: 86 });
const settle = (page, ms = 700) => page.waitForTimeout(ms);

const topicOf = "window.columns.topic_names.indexOf('Aplikasi kasir')";
/** Chooses the first chat of the close topic with this state, through the keyboard. */
async function choose(page, state) {
  const node = await page.evaluate(([wanted, named]) => {
    const columns = window.columns;
    const t = columns.topic_names.indexOf(named);
    return columns.state.findIndex((value, i) => value === wanted && columns.topic[i] === t);
  }, [state, "Aplikasi kasir"]);
  await page.evaluate((chosen) => {
    window.living.engine().select(chosen);
    document.querySelector(".ui2-living-stage").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  }, node);
  await settle(page, 900);
}
const close = (page) => page.evaluate((expression) => {
  window.living.engine().focusTopic(Math.max(0, eval(expression)));
  window.living.engine().setPhase(40);
}, topicOf);

try {
  const page = await open("theme=dark&lang=id");
  await page.evaluate(() => window.living.engine().setPhase(40));
  await settle(page);
  await shot(page, "01-universe");

  await page.getByRole("radio", { name: "Ringan", exact: true }).click();
  await settle(page);
  await shot(page, "08-light");
  await page.getByRole("radio", { name: "Bergerak", exact: true }).click();
  await settle(page);

  await close(page);
  await settle(page);
  await shot(page, "02-topic-close");

  // 06-dragging: drag the Aplikasi kasir sun and hold while taking the picture.
  const sunAt = await page.evaluate((expression) => {
    const t = Math.max(0, eval(expression));
    const engine = window.living.engine();
    const count = window.columns.ids.length;
    const [x, y] = engine.screenOf(count + t);
    const box = document.querySelector(".ui2-living-stage").getBoundingClientRect();
    return { x: box.left + x, y: box.top + y };
  }, topicOf);
  await page.mouse.move(sunAt.x, sunAt.y);
  await page.mouse.down();
  await page.mouse.move(sunAt.x + 120, sunAt.y - 30, { steps: 10 });
  await settle(page, 600);
  await shot(page, "06-dragging");
  await page.mouse.up();
  await close(page);
  await settle(page, 900);

  await choose(page, 1);
  await shot(page, "03-card-live");
  await choose(page, 3);
  await shot(page, "04-card-dead-star");
  await page.locator('[data-ui2-control="legend"]').click();
  await settle(page);
  await shot(page, "05-line-meanings");
  await page.locator('[data-ui2-control="legend"]').click();
  await page.getByRole("radio", { name: "Ringan", exact: true }).click();
  await settle(page);
  await shot(page, "08-light-close");
  await page.getByRole("radio", { name: "Bergerak", exact: true }).click();
  await page.setViewportSize({ width: 1100, height: 760 });
  await choose(page, 1);
  await shot(page, "laptop-card-id");
  await page.context().close();

  const lightWide = await open("theme=light&lang=en");
  await lightWide.evaluate(() => window.living.engine().setPhase(40));
  await settle(lightWide);
  await shot(lightWide, "wide-light-en");
  await lightWide.context().close();

  const dense = await open("theme=dark&lang=id&dense=1");
  await dense.evaluate(() => window.living.engine().setPhase(40));
  await settle(dense);
  await shot(dense, "12-many-topics");
  await dense.context().close();

  const narrow = await open("theme=light", { width: 430, height: 860 });
  await shot(narrow, "narrow-list-en");
  await narrow.getByRole("radio", { name: "Map", exact: true }).click();
  await settle(narrow, 2000);
  await narrow.locator(".ui2-living-stage").scrollIntoViewIfNeeded();
  await shot(narrow, "narrow-light-en");
  await choose(narrow, 2);
  await shot(narrow, "narrow-card-en");
  await narrow.context().close();

  // Side-by-side comparison sheet: reference (left) vs WP44 (right).
  const pairs = [
    ["01-universe.jpg", "01-universe.jpg", "01 · Universe"],
    ["02-topic-close.jpg", "02-topic-close.jpg", "02 · Topic close"],
    ["03-card-live.jpg", "03-card-live.jpg", "03 · Live chat card"],
    ["04-card-dead-star.jpg", "04-card-dead-star.jpg", "04 · Dead star card"],
    ["05-line-meanings.jpg", "05-line-meanings.jpg", "05 · Line meanings"],
    ["06-dragging.jpg", "06-dragging.jpg", "06 · Dragging a topic"],
    ["08-light.jpg", "08-light.jpg", "08 · Light mode"],
    ["12-almost-all-curated.jpg", "12-many-topics.jpg", "12 · 100 topics"],
  ];
  const img = (file) => `data:image/jpeg;base64,${readFileSync(file).toString("base64")}`;
  const html = `<!doctype html><meta charset="utf-8"><style>
    body{margin:0;padding:24px;background:#0c1026;color:#f4ead6;font:14px system-ui,sans-serif}
    h1{margin:0 0 16px;font-size:20px}
    .grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:24px}
    .row-title{grid-column:1/-1;font-weight:600;margin:8px 0 0;font-size:15px}
    figure{margin:0;background:#121735;border:1px solid #28305f;border-radius:8px;overflow:hidden}
    figcaption{padding:6px 10px;font-size:12px;color:#bdb9c2}
    img{display:block;width:100%;height:auto}
  </style><h1>WP44 vs Reference (docs/ui/evidence/living-constellation)</h1><div class="grid">${
    pairs.map(([ref, ours, label]) => `
      <div class="row-title">${label}</div>
      <figure><figcaption>Reference: ${ref}</figcaption><img src="${img(join(refDir, ref))}"></figure>
      <figure><figcaption>WP44: ${ours}</figcaption><img src="${img(join(out, ours))}"></figure>`).join("")
  }</div>`;
  const sheetCtx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  const sheetPage = await sheetCtx.newPage();
  await sheetPage.setContent(html, { waitUntil: "load" });
  await sheetPage.screenshot({ path: join(out, "comparison-sheet.jpg"), type: "jpeg", quality: 82, fullPage: true });
  await sheetCtx.close();
} finally {
  console.log(errors.length ? errors.join("\n") : "no page errors");
  await browser.close();
  await server.close();
}
