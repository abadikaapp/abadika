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
  await page.waitForSelector(".ui2-living-stage canvas", { timeout: 60_000 });
  await page.waitForTimeout(2600);
  return page;
}

const shot = (page, name) => page.screenshot({ path: join(out, `${name}.jpg`), type: "jpeg", quality: 86 });
const settle = (page, ms = 700) => page.waitForTimeout(ms);

try {
  const page = await open("theme=dark");
  await page.evaluate(() => window.living.engine().setPhase(40));
  await settle(page);
  await shot(page, "01-universe");
  await page.evaluate(() => { window.living.engine().focusTopic(0); window.living.engine().setPhase(40); });
  await settle(page);
  await shot(page, "02-topic-close");
  await page.getByRole("radio", { name: "Light", exact: true }).click();
  await settle(page);
  await shot(page, "08-light-close");
  await page.context().close();

  const dense = await open("theme=dark&dense=1");
  await dense.evaluate(() => window.living.engine().setPhase(40));
  await settle(dense);
  await shot(dense, "12-many-topics");
  await dense.context().close();
} finally {
  console.log(errors.length ? errors.join("\n") : "no page errors");
  await browser.close();
  await server.close();
}
