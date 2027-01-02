// MP-WP50 evidence pictures with invented data. From the repository root: node docs/ui/evidence/wp50/capture.mjs
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../..");
const { chromium } = createRequire(join(root, "package.json"))("@playwright/test");
const { createServer } = await import("vite");
const out = join(here, "shots");
mkdirSync(out, { recursive: true });
const sizes = { wide: [1440, 860], laptop: [1180, 760], narrow: [420, 800] };
const jobs = [];
for (const page of ["sources", "settings", "archive"]) {
  for (const theme of ["light", "dark"]) for (const lang of ["en", "id"]) for (const size of Object.keys(sizes)) {
    jobs.push({ page, theme, lang, size, state: "done" });
  }
  if (page !== "sources") for (const state of ["running", "failed"]) jobs.push({ page, theme: "light", lang: "id", size: "laptop", state });
}
const server = await createServer({ root, logLevel: "warn", server: { port: 5201, strictPort: false } });
await server.listen();
const browser = await chromium.launch({ channel: "msedge", headless: true });
const errors = [];
const take = async ({ page: name, theme, lang, size, state }) => {
  const [width, height] = sizes[size];
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();
  const label = `${name}-${state}-${theme}-${lang}-${size}`;
  page.on("pageerror", (error) => errors.push(`${label}: ${error.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`${label}: ${m.text()}`); });
  await page.goto(`${server.resolvedUrls.local[0]}docs/ui/evidence/wp50/harness.html?${new URLSearchParams({ page: name, theme, lang, state })}`);
  await page.waitForSelector(".ui2-stack, .ui2-banner", { timeout: 15_000 }).catch(async () => { throw new Error(`${label}: ${errors.join(" | ")} ${(await page.textContent("body"))?.slice(0, 300)}`); });
  await page.waitForTimeout(700);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  if (overflow > 0) errors.push(`${label}: ${overflow} px wider than the window`);
  await page.screenshot({ path: join(out, `${label}.jpg`), type: "jpeg", quality: 84 });
  await context.close();
};
try {
  await take(jobs[0]);
  const rest = jobs.slice(1);
  await Promise.all([0, 1, 2].map(async () => { while (rest.length) await take(rest.shift()); }));
} finally {
  await browser.close();
  await server.close();
}
console.log(`${jobs.length} pictures`, errors);
