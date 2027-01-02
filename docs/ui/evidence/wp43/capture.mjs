// MP-WP43 evidence: pictures of the living map with the shared fixture, from the
// views of the visual reference, and measurements in the same browser.
// Usage, from the repository root: node docs/ui/evidence/wp43/capture.mjs [pictures|measure|nogpu|widths]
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
const what = process.argv[2] ?? "pictures";

const server = await createServer({ root, logLevel: "warn", server: { port: 5199, strictPort: false } });
await server.listen();
const base = `${server.resolvedUrls.local[0]}docs/ui/evidence/wp43/harness.html`;
const browser = await chromium.launch({
  channel: "msedge",
  headless: true,
  args: process.env.NO_GPU
    ? ["--disable-gpu", "--disable-software-rasterizer", "--disable-3d-apis"]
    : ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"],
});
const errors = [];

async function open(query, size = { width: 1440, height: 860 }) {
  const context = await browser.newContext({ viewport: size });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto(`${base}?${query}`);
  await page.waitForSelector(".ui2-living-stage canvas, .ui2-living-dev", { timeout: 60_000 });
  return page;
}

const shot = (page, name) => page.screenshot({ path: join(out, `${name}.jpg`), type: "jpeg", quality: 86 });
const settle = (page, ms = 700) => page.waitForTimeout(ms);
/** Same moment of motion in every picture. */
const still = (page) => page.evaluate(() => window.living.engine().setPhase(40));
const onPage = async (page, node) => {
  const [x, y] = await page.evaluate((i) => window.living.engine().screenOf(i), node);
  const box = await page.locator(".ui2-living-stage").boundingBox();
  return [box.x + x, box.y + y];
};

try {
  if (what === "pictures") {
    const page = await open("theme=dark");
    await settle(page, 2600); await still(page); await settle(page);
    await shot(page, "01-universe");
    // A card: a chat a little way out from the middle, clicked as a person would.
    const [x, y] = await onPage(page, 300);
    await page.mouse.click(x, y); await settle(page);
    await shot(page, "03-card");
    await page.getByRole("button", { name: "Show full chat" }).click(); await settle(page);
    await shot(page, "03b-full-chat");
    await page.getByRole("button", { name: "Back to the map" }).click(); await settle(page);
    await shot(page, "03c-back");
    await page.getByRole("button", { name: "Close" }).click();
    // Dragging, zoomed in as in picture 06.
    await page.evaluate(() => {
      const engine = window.living.engine();
      engine.fit();
      engine.setCamera({ x: 40, y: 20, z: 6 });
      engine.setPhase(40);
    });
    await settle(page);
    const node = await page.evaluate(() => {
      const engine = window.living.engine();
      const box = document.querySelector(".ui2-living-stage").getBoundingClientRect();
      for (let i = 1; i < 9000; i += 1) {
        const [px, py] = engine.screenOf(i);
        if (Math.hypot(px - box.width / 2, py - box.height / 2) < 90) return i;
      }
      return 0;
    });
    const [px, py] = await onPage(page, node);
    await page.mouse.move(px, py); await page.mouse.down();
    await page.mouse.move(px + 190, py - 130, { steps: 14 }); await settle(page, 450);
    const held = await onPage(page, node);
    console.log(`held point off the hand: ${Math.hypot(held[0] - px - 190, held[1] - py + 130).toFixed(1)} px`);
    await shot(page, "06-dragging");
    await page.mouse.up(); await settle(page, 2500);
    const rest = await onPage(page, node);
    console.log(`after letting go, from its start: ${Math.hypot(rest[0] - px, rest[1] - py).toFixed(1)} px`);
    await shot(page, "06b-after-letting-go");
    await page.evaluate(() => window.living.engine().fit());
    await page.getByRole("radio", { name: "Light", exact: true }).click(); await settle(page);
    await still(page); await settle(page);
    await shot(page, "08-light");
    await page.context().close();

    const light = await open("theme=light&lang=id");
    await settle(light, 2600); await still(light);
    const [lx, ly] = await onPage(light, 300);
    await light.mouse.click(lx, ly); await settle(light);
    await shot(light, "light-theme-id-card");
    await light.context().close();

    for (const [name, size, query] of [
      ["laptop-en-light", { width: 1180, height: 760 }, "theme=light"],
      ["laptop-id-dark", { width: 1180, height: 760 }, "theme=dark&lang=id"],
      ["narrow-en-dark", { width: 420, height: 800 }, "theme=dark"],
      ["narrow-id-light", { width: 420, height: 800 }, "theme=light&lang=id"],
    ]) {
      const view = await open(query, size);
      await settle(view, 2600); await still(view); await settle(view);
      if (name.startsWith("narrow")) {
        const [cx, cy] = await onPage(view, 0);
        await view.mouse.click(cx, cy); await settle(view);
      }
      await shot(view, name);
      await view.context().close();
    }
    const dev = await open("theme=dark&switch=1");
    await settle(dev, 1500);
    await shot(dev, "dev-switch-current");
    await dev.getByRole("radio", { name: "Living map (preview)" }).click(); await settle(dev, 2500);
    await shot(dev, "dev-switch-living");
    await dev.context().close();
  } else if (what === "widths") {
    // The card never covers the chosen point, at the widths around the switch.
    const where = (page) => page.evaluate(() => {
      const engine = window.living.engine();
      const stage = document.querySelector(".ui2-living-stage");
      const box = stage.getBoundingClientRect();
      const card = document.querySelector(".ui2-living-card").getBoundingClientRect();
      const [x, y] = engine.screenOf(engine.selected());
      const px = box.left + stage.clientLeft + x;
      const py = box.top + stage.clientTop + y;
      return {
        stage: stage.clientWidth,
        card: stage.dataset.card,
        point: [Math.round(px), Math.round(py)],
        cardBox: [Math.round(card.left), Math.round(card.top), Math.round(card.right), Math.round(card.bottom)],
        covered: px >= card.left && px <= card.right && py >= card.top && py <= card.bottom,
      };
    });
    const click = async (page) => {
      const [x, y] = await onPage(page, 1500);
      await page.mouse.click(x, y); await settle(page);
    };
    for (const width of [760, 900, 1000, 1100]) {
      const page = await open("theme=dark", { width, height: 800 });
      await settle(page, 2600);
      await click(page);
      console.log(width, JSON.stringify(await where(page)));
      await shot(page, `card-at-${width}`);
      await page.context().close();
    }
    // The same card while the window changes size.
    const page = await open("theme=dark", { width: 1440, height: 860 });
    await settle(page, 2600);
    await click(page);
    for (const width of [1100, 1000, 900, 760, 1440]) {
      await page.setViewportSize({ width, height: 800 }); await settle(page);
      console.log("resized to", width, JSON.stringify(await where(page)));
    }
    await page.context().close();
    const other = await open("theme=dark", { width: 1000, height: 700 });
    await settle(other, 1500);
    const zoom = () => other.evaluate(() => +window.living.engine().camera().z.toFixed(3));
    const small = await zoom();
    await other.setViewportSize({ width: 1900, height: 1000 }); await settle(other);
    const large = await zoom();
    await other.getByRole("button", { name: "Show all" }).click();
    console.log(`untouched zoom ${small} -> ${large}; Show all ${await zoom()}`);
    await other.getByRole("radio", { name: "Light", exact: true }).focus();
    await other.keyboard.press("Enter"); await settle(other, 300);
    console.log("focus after choosing:", await other.evaluate(() => document.activeElement?.textContent));
    await other.getByRole("radio", { name: "Moving", exact: true }).click(); await settle(other, 300);
    await other.evaluate(() => {
      document.querySelector(".ui2-living-points").getContext("webgl2").getExtension("WEBGL_lose_context").loseContext();
    });
    await settle(other, 500);
    const lost = await other.evaluate(() => [window.living.engine().mode(), window.living.engine().lightReason(), window.living.engine().canMove()]);
    await other.getByRole("radio", { name: "Moving", exact: true }).click(); await settle(other, 500);
    console.log("lost context:", JSON.stringify(lost), "then chosen:", await other.evaluate(() => window.living.engine().mode()));
    await other.context().close();
  } else if (what === "nogpu") {
    const page = await open("theme=dark");
    await settle(page, 2500);
    const result = await page.evaluate(async () => {
      const stage = document.querySelector(".ui2-living-stage");
      const engine = window.living.engine();
      const times = [];
      for (let i = 0; i < 20; i += 1) {
        const a = performance.now();
        stage.dispatchEvent(new WheelEvent("wheel", { deltaY: i % 2 ? 120 : -120, clientX: 700, clientY: 400, cancelable: true }));
        await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
        times.push(performance.now() - a);
      }
      times.sort((a, b) => a - b);
      return { mode: engine.mode(), reason: engine.lightReason(), responseP50: +times[10].toFixed(1), responseMax: +times[19].toFixed(1) };
    });
    console.log(JSON.stringify(result));
  } else {
    const page = await open("theme=dark");
    const gpu = await page.evaluate(() => {
      const gl = document.createElement("canvas").getContext("webgl2");
      const info = gl?.getExtension("WEBGL_debug_renderer_info");
      return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : "unknown";
    });
    const frames = (seconds) => page.evaluate((s) => new Promise((done) => {
      const gaps = [];
      let last = performance.now();
      const end = last + s * 1000;
      const tick = (now) => {
        gaps.push(now - last);
        last = now;
        // Keeps the engine out of its slow-down while measuring.
        document.querySelector(".ui2-living-stage").dispatchEvent(new PointerEvent("pointermove", { clientX: 0, clientY: 0 }));
        if (now < end) requestAnimationFrame(tick);
        else {
          gaps.sort((a, b) => a - b);
          done({ p50: +gaps[gaps.length >> 1].toFixed(2), p95: +gaps[Math.floor(gaps.length * 0.95)].toFixed(2), n: gaps.length });
        }
      };
      requestAnimationFrame(tick);
    }), seconds);
    await settle(page, 2500);
    const moving = await frames(5);
    const client = await page.context().newCDPSession(page);
    const heap = async () => {
      await client.send("HeapProfiler.collectGarbage");
      const { usedSize, backingStorageSize } = await client.send("Runtime.getHeapUsage");
      return +((usedSize + (backingStorageSize ?? 0)) / 1048576).toFixed(1);
    };
    const drawCost = await page.evaluate(() => {
      const engine = window.living.engine();
      const times = [];
      for (let i = 0; i < 20; i += 1) {
        const a = performance.now();
        engine.screenOf(i);
        engine.select(i);
        times.push(performance.now() - a);
      }
      return Math.max(...times);
    });
    await page.getByRole("radio", { name: "Light", exact: true }).click(); await settle(page);
    // Light: from a wheel step to the next painted frame.
    const lightMs = await page.evaluate(async () => {
      const stage = document.querySelector(".ui2-living-stage");
      const times = [];
      for (let i = 0; i < 20; i += 1) {
        const a = performance.now();
        stage.dispatchEvent(new WheelEvent("wheel", { deltaY: i % 2 ? 120 : -120, clientX: 700, clientY: 400, cancelable: true }));
        await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
        times.push(performance.now() - a);
      }
      times.sort((a, b) => a - b);
      return { p50: +times[10].toFixed(1), max: +times[19].toFixed(1) };
    });
    const open9000 = await (async () => {
      const samples = [];
      for (let i = 0; i < 3; i += 1) {
        const view = await open("theme=dark");
        await view.waitForFunction(() => window.living?.engine()?.stats().draws > 0);
        samples.push(await view.evaluate(async () => {
          // Leave the page and come back: data to first drawn frame.
          window.shell.navigate("/home");
          const a = performance.now();
          window.shell.navigate("/constellation");
          while (!(window.living.engine()?.stats().draws > 0)) await new Promise((r) => requestAnimationFrame(r));
          return +(performance.now() - a).toFixed(0);
        }));
        await view.context().close();
      }
      return samples;
    })();
    const memory = await (async () => {
      const view = await open("theme=dark");
      await view.evaluate(() => window.shell.navigate("/home"));
      const cdp = await view.context().newCDPSession(view);
      const read = async () => {
        await cdp.send("HeapProfiler.collectGarbage");
        const usage = await cdp.send("Runtime.getHeapUsage");
        return (usage.usedSize + (usage.backingStorageSize ?? 0)) / 1048576;
      };
      const before = await read();
      await view.evaluate(() => window.shell.navigate("/constellation"));
      await settle(view, 2500);
      const after = await read();
      await view.context().close();
      return +(after - before).toFixed(1);
    })();
    const many = await open("theme=dark&chats=100000");
    await settle(many, 3000);
    const at100k = await many.evaluate(() => ({ mode: window.living.engine().mode() }));
    console.log(JSON.stringify({ gpu, moving9000: moving, pickAndSelectMaxMs: +drawCost.toFixed(1), lightResponseMs: lightMs, reopenMs: open9000, pageJsMemoryMB: memory, at100000: at100k }, null, 2));
  }
} finally {
  await browser.close();
  await server.close();
}
if (errors.length) { console.error(errors); process.exitCode = 1; }
