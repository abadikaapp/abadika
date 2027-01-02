// MP-WP51a: measures the page frame of every page and takes pictures. From the repository root:
// node docs/ui/evidence/wp51a/frame.mjs [pictures folder]   exit 1 when an edge differs by more than 1 px
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../..");
const { chromium } = createRequire(join(root, "package.json"))("@playwright/test");
const { createServer } = await import("vite");
const out = resolve(process.argv[2] ?? join(here, "shots"));
mkdirSync(out, { recursive: true });

const sizes = { wide: [1440, 860], laptop: [1180, 760], narrow: [420, 800] };
const open = {
  home: ["home"], memory: ["memory"], "memory-detail": ["memory", "button.ui2-mem-row"],
  archive: ["archive"], reader: ["archive", ".ui2-list-card button.ui2-list-row, button.ui2-chats-row"],
  map: ["constellation"], "map-chat": ["constellation", "chat"], "map-list": ["constellation", "list"],
  sources: ["sources"], connections: ["connections"], settings: ["settings"],
};
const looks = [["light", "en"], ["dark", "id"]];
const jobs = [];
for (const name of Object.keys(open)) for (const size of Object.keys(sizes)) for (const [theme, lang] of looks) {
  jobs.push({ name, size, theme, lang, short: false });
  if (theme === "light") jobs.push({ name, size, theme, lang, short: true });
}
const server = await createServer({ root, logLevel: "error", server: { port: 5203, strictPort: false, watch: null, hmr: false } });
await server.listen();
const browser = await chromium.launch({ channel: "msedge", headless: true, ignoreDefaultArgs: ["--hide-scrollbars"], args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"] });
const rows = [];
const errors = [];

async function take({ name, size, theme, lang, short }) {
  const [width, height] = sizes[size];
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce" });
  const page = await context.newPage();
  const label = `${name}-${theme}-${lang}-${size}${short ? "-short" : ""}`;
  page.on("pageerror", (error) => errors.push(`${label}: ${error.message}`));
  const [route, step] = open[name];
  try {
    await page.goto(`${server.resolvedUrls.local[0]}docs/ui/evidence/wp51a/harness.html?${new URLSearchParams({ page: route, theme, lang, ...(short ? { short: "1" } : {}) })}`);
    await page.waitForSelector(".ui2-shell-view h1", { timeout: 30_000 });
    await page.waitForTimeout(900);
    if (step === "list") {
      const radio = page.getByRole("radio", { name: lang === "id" ? "Daftar" : "List", exact: true });
      if (await radio.count()) await radio.first().click();
    } else if (route === "constellation") {
      if (size === "narrow") await page.getByRole("radio", { name: lang === "id" ? "Peta" : "Map", exact: true }).first().click();
      if (step === "chat") {
        await page.waitForTimeout(600);
        await page.evaluate(() => {
          window.living.engine().select(0);
          document.querySelector(".ui2-living-stage").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        });
        await page.waitForTimeout(600);
        await page.locator(".ui2-living-stage button.ui2-btn-primary").first().click({ timeout: 4000 });
      }
    } else if (step) await page.locator(step).first().click({ timeout: 4000 });
    await page.waitForTimeout(700);
    const m = await page.evaluate(() => {
      const view = document.querySelector(".ui2-shell-view");
      const column = document.querySelector(".ui2-shell-main-column");
      const box = (el) => el.getBoundingClientRect();
      const shown = (el) => box(el).width > 0 && box(el).height > 0;
      const h1 = [...view.querySelectorAll("h1")].find(shown);
      // Everything a person sees as a block, except the map's drawing area.
      const blocks = [...view.querySelectorAll(".ui2-card, .ui2-list-card, .ui2-banner, .ui2-set, .ui2-chats-reader, .ui2-mem-detail, .ui2-living-head, .ui2-constellation-controls")]
        .filter((el) => shown(el) && !el.closest(".ui2-living-stage") && !el.closest("aside"));
      // Each of these fills the frame by itself, so each is compared on its own.
      const frames = [".ui2-constellation-controls", ".ui2-living-head", ".ui2-chats-reader", ".ui2-mem-detail", ".ui2-set"]
        .map((name) => [name, view.querySelector(name)]).filter(([, el]) => el && shown(el)).map(([name, el]) => [name, box(el).left, box(el).right]);
      const stage = document.querySelector(".ui2-living-stage");
      const first = [...view.querySelectorAll("*")].filter((el) => shown(el) && el.children.length === 0)[0];
      return {
        frames,
        scroll: column.scrollHeight > column.clientHeight + 1,
        h1: h1 ? [box(h1).left, box(h1).top + column.scrollTop].map((v) => Math.round(v * 10) / 10) : null,
        top: first ? Math.round((box(first).top + column.scrollTop) * 10) / 10 : null,
        left: Math.round(Math.min(...blocks.map((el) => box(el).left)) * 10) / 10,
        right: Math.round(Math.max(...blocks.map((el) => box(el).right)) * 10) / 10,
        stage: stage && shown(stage) ? [box(stage).left, box(stage).right, box(stage).height].map(Math.round) : null,
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    rows.push({ label, name, size, short, ...m });
    if (!short) await page.screenshot({ path: join(out, `${name}-${theme}-${lang}-${size}.jpg`), type: "jpeg", quality: 84 });
  } catch (error) {
    errors.push(`${label}: ${String(error.message).split("\n")[0]}`);
  }
  await context.close();
}
try {
  await take(jobs[0]);
  const rest = jobs.slice(1);
  await Promise.all([0, 1, 2, 3, 4].map(async () => { while (rest.length) await take(rest.shift()); }));
} finally {
  await browser.close();
  await server.close();
}
let wrong = 0;
for (const size of Object.keys(sizes)) {
  const of = rows.filter((r) => r.size === size).sort((a, b) => a.label.localeCompare(b.label));
  const home = of.find((r) => r.name === "home");
  console.log(`\n${size}: home left ${home?.left} right ${home?.right} title ${home?.h1}`);
  for (const r of of) {
    const inner = r.name === "reader" || r.name === "map-chat" || r.name === "memory-detail";
    const bad = ["left", "right"].filter((k) => Math.abs(r[k] - home[k]) > 1);
    if (!inner && r.h1 && (Math.abs(r.h1[0] - home.h1[0]) > 1 || Math.abs(r.h1[1] - home.h1[1]) > 1)) bad.push("title");
    for (const [part, left, right] of r.frames) {
      if (Math.abs(left - home.left) > 1 || Math.abs(right - home.right) > 1) bad.push(`${part} ${Math.round(left - home.left)}/${Math.round(right - home.right)}`);
    }
    if (r.overflow > 0) bad.push(`overflow ${r.overflow}`);
    if (bad.length) wrong += 1;
    console.log(`${bad.length ? "BAD " : "ok  "}${r.label.padEnd(38)} L${r.left} R${r.right} h1 ${r.h1} top ${r.top} ${r.scroll ? "scroll" : ""} ${r.stage ? `stage ${r.stage}` : ""} ${bad.join(",")}`);
  }
}
console.log(`\n${rows.length} measured, ${wrong} with a difference`, errors);
process.exitCode = wrong || errors.length ? 1 : 0;
