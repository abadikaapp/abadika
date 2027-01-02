// MP-WP44 evidence: pictures of the living map with the shared fixture, taken from
// the views of the visual reference. Usage, from the repository root:
// node docs/ui/evidence/wp44/capture.mjs
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../..");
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
  await close(page);
  await settle(page);
  await shot(page, "02-topic-close");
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
} finally {
  console.log(errors.length ? errors.join("\n") : "no page errors");
  await browser.close();
  await server.close();
}
