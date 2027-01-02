import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import type { Invoke } from "../src/reader.js";
import { asLivingChats, wipeLivingChats } from "../src/ui2/constellation/living/data.js";
import { createLivingEngine, type LightReason, type LivingMode } from "../src/ui2/constellation/living/engine.js";
import { grab } from "../src/ui2/constellation/living/springs.js";
import { buildLivingScene, distanceFor, nodePosition, NODE_STRIDE } from "../src/ui2/constellation/living/layout.js";
import { lineInstances, lineShow } from "../src/ui2/constellation/living/lines.js";
import { placeTitles, placeYearLabels } from "../src/ui2/constellation/living/overlay.js";
import { createLivingMapPage } from "../src/ui2/constellation/living/page.js";
import type { LivingRenderer, RendererFactory } from "../src/ui2/constellation/living/view.js";
import { createI18nController } from "../src/ui2/i18n/index.js";
import { livingMapColumns, livingMapFixture } from "./fixtures/living-map.js";

const ROOT = path.resolve(import.meta.dirname, "..");

// ---- the shared fixture -------------------------------------------------

/** Runs the prototype's own data code, without its page or GPU. */
function prototypeData(count: number) {
  const html = readFileSync(path.join(ROOT, "docs/ui/evidence/living-constellation/index.html"), "utf8");
  const from = html.indexOf("let seed=7;");
  const to = html.indexOf("/* ---------- GPU");
  assert.ok(from > 0 && to > from, "the prototype's data section moved");
  const run = new Function(
    "matchMedia",
    `const alloc=()=>{},fit=()=>{};${html.slice(from, to)}
     build(${count});
     return {node,topics,links,meta,N,titleOf,dateOf,apps};`,
  );
  return run(() => ({ matches: false }));
}

test("WP43: the fixture holds the prototype's data: same chats, topics, states and links", () => {
  const proto = prototypeData(9_000);
  const fixture = livingMapFixture();
  const index = (i: number) => 9_000 + 128 - 1 - i;
  assert.equal(fixture.chats.length, 9_000);
  assert.deepEqual(
    fixture.topics.map((t) => [t.name, t.distance, t.angle, t.members]),
    proto.topics.map((t: { name: string; R: number; A: number; mem: number[] }) =>
      [t.name, t.R, t.A, t.mem.map(index)]),
  );
  const states = ["raw", "live", "part", "dead"];
  const kinds = ["related", "continues", "replaced", "supports", "conflicts"];
  for (let i = 128; i < 9_128; i += 1) {
    const chat = fixture.chats[index(i)]!;
    const meta = proto.meta.get(i);
    assert.equal(chat.title, proto.titleOf(i));
    assert.equal(chat.app, proto.apps[(i * 3) % 4]);
    assert.equal(chat.dateMs, proto.dateOf(i).getTime());
    assert.equal(chat.state, states[meta?.state ?? 0]);
    assert.equal(chat.topic, meta?.topic ?? -1);
  }
  const protoLinks = [];
  for (let k = 0; k < proto.links.length; k += 3) {
    protoLinks.push({ from: index(proto.links[k]), to: index(proto.links[k + 1]), kind: kinds[proto.links[k + 2]] });
  }
  assert.deepEqual(fixture.links, protoLinks);
});

test("WP43: the fixture is stable from run to run", () => {
  const digest = () => createHash("sha256").update(JSON.stringify(livingMapFixture())).digest("hex");
  const first = digest();
  assert.equal(digest(), first);
  assert.equal(first, "82f49bf7eb14fbc75a0e26a9846f6b77fc379619d2afea93ec32923cd5ab6502");
});

// ---- data and layout ----------------------------------------------------

test("WP43: a bad answer is refused whole and a good one can be wiped", () => {
  const good = livingMapColumns();
  const chats = asLivingChats(good);
  assert.equal(chats.count, 9_000);
  for (const bad of [
    null,
    { ...good, titles: good.titles.slice(1) },
    { ...good, app: good.app.map(() => 99) },
    { ...good, date_source: good.date_source.map(() => 4) },
    { ...good, ids: Array.from({ length: 100_001 }, () => "x") },
  ]) {
    assert.throws(() => asLivingChats(bad), /bad column/);
  }
  wipeLivingChats(chats);
  assert.equal(chats.count, 0);
  assert.equal(chats.titles.length + chats.ids.length, 0);
});

test("WP43: newest in the middle, years as rings, and a place that survives a restart", () => {
  const chats = asLivingChats(livingMapColumns());
  const scene = buildLivingScene(chats);
  const radius = (i: number) => scene.nodes[i * NODE_STRIDE]!;
  const loose = Array.from({ length: chats.count }, (_, i) => i).filter((i) => chats.topic[i] === -1);
  assert.equal(loose[0], 0);
  assert.equal(radius(0), 0);
  for (let k = 1; k < loose.length; k += 1) assert.ok(radius(loose[k]!) >= radius(loose[k - 1]!));
  for (const i of loose.slice(0, 500)) {
    assert.ok(Math.abs(radius(i) - 11.5 * Math.sqrt(9_000) * (i / 9_000) ** 0.68) < 0.01);
  }
  assert.equal(distanceFor(0, 0), 0);
  assert.deepEqual(scene.rings.map((ring) => ring.year), [2026, 2025]);
  assert.deepEqual(buildLivingScene(asLivingChats(livingMapColumns())).nodes, scene.nodes);
  const at = nodePosition(scene, 4_500, 0, [0, 0]);
  const later = nodePosition(scene, 4_500, 60, [0, 0]);
  assert.ok(Math.hypot(at[0] - later[0], at[1] - later[1]) > 1, "points move");
});

/** Sun places on the untilted plane, where distances do not change with time. */
function suns(scene: ReturnType<typeof buildLivingScene>) {
  return scene.topics.map((topic) => {
    const [radius, angle] = [scene.nodes[topic.node * NODE_STRIDE]!, scene.nodes[topic.node * NODE_STRIDE + 1]!];
    return { x: radius * Math.cos(angle), y: radius * Math.sin(angle), radius, angle, extent: topic.extent };
  });
}

test("WP44: a sun per topic, its chats around it, and no topic over another", () => {
  for (const full of [false, true]) {
    const chats = asLivingChats(livingMapColumns(livingMapFixture(9_000, full)));
    const scene = buildLivingScene(chats);
    assert.equal(scene.topics.length, full ? 100 : 20);
    assert.equal(scene.count, 9_000 + scene.topics.length);
    const places = suns(scene);
    places.forEach((a, i) => places.slice(i + 1).forEach((b) => {
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.extent + b.extent + 16 - 0.01, "two topics overlap");
    }));
    scene.topics.forEach((topic, t) => {
      const newest = topic.members[0];
      assert.ok(newest === undefined || places[t]!.radius >= distanceFor(newest, 9_000) - 0.01, "never nearer than its newest chat");
      assert.ok(Math.abs(topic.extent - (16 + 8.5 * Math.sqrt(topic.members.length))) < 1e-6);
      topic.members.forEach((i, j) => {
        assert.equal(chats.topic[i], t);
        const orbit = scene.nodes[i * NODE_STRIDE + 3]!;
        assert.ok(orbit >= 15 + 8.5 * Math.sqrt(j) - 0.01 && orbit <= 18 + 8.5 * Math.sqrt(j) + 0.01);
        assert.ok(orbit < topic.extent + 3, "a member stays inside its topic");
        // Member and sun turn together, so the topic holds its shape.
        for (const phase of [0, 500]) {
          const sun = nodePosition(scene, topic.node, phase, [0, 0]);
          const at = nodePosition(scene, i, phase, [0, 0]);
          assert.ok(Math.hypot(at[0] - sun[0], at[1] - sun[1]) <= orbit + 0.01);
        }
      });
    });
  }
});

test("WP44: a topic is found in the same place after a restart, and a new one moves none", () => {
  const columns = livingMapColumns(livingMapFixture(9_000));
  const first = suns(buildLivingScene(asLivingChats(columns)));
  assert.deepEqual(suns(buildLivingScene(asLivingChats(structuredClone(columns)))), first);
  const more = structuredClone(columns);
  more.topic_keys.push("a-new-topic");
  more.topic_names.push("A new topic");
  more.topic_order.push(20);
  more.topic_parent.push(-1);
  const after = suns(buildLivingScene(asLivingChats(more)));
  assert.deepEqual(after.slice(0, 20), first);
});

test("WP44: state and colour reach the numbers the GPU reads", () => {
  const chats = asLivingChats(livingMapColumns(livingMapFixture(600)));
  const scene = buildLivingScene(chats);
  for (let i = 0; i < chats.count; i += 1) {
    const kind = scene.nodes[i * NODE_STRIDE + 7]!;
    assert.equal(kind % 8, chats.state[i]);
    if (chats.topic[i]! >= 0) assert.equal(Math.floor(kind / 8), scene.topics[chats.topic[i]!]!.hue);
  }
  assert.equal(new Set(scene.topics.map((topic) => topic.hue)).size, 8);
  assert.equal(scene.links.length, chats.links.kind.length * 3);
});

test("WP44: a topic's own lines wait for zoom; lines between topics show from far", () => {
  const scene = buildLivingScene(asLivingChats(livingMapColumns(livingMapFixture(9_000))));
  const lines = lineInstances(scene);
  assert.equal(lines.length / 4, scene.links.length / 3);
  let inside = 0;
  for (let k = 0; k < lines.length; k += 4) if (lines[k + 3]! >= 0) inside += 1;
  assert.ok(inside > 100 && inside < lines.length / 4, "both sorts of line are present");
  const extent = scene.topics[0]!.extent;
  assert.equal(lineShow(400, extent, 0.3), 0, "inside a topic, far away");
  assert.equal(lineShow(400, extent, 2), 1, "inside a topic, near");
  assert.equal(lineShow(400, -1, 0.3), 1, "between topics");
  assert.equal(lineShow(20, -1, 0.3), 0, "too short to draw");
});

test("WP44: titles are whole, never overlap, stay clear of the card, and are fewer far away", () => {
  const scene = buildLivingScene(asLivingChats(livingMapColumns(livingMapFixture(9_000, true))));
  const [width, height] = [1200, 700];
  const placed = (zoom: number, cover = { right: 0, bottom: 0 }, selected = -1) => placeTitles({
    scene,
    suns: scene.topics.map((topic) => {
      const [x, y] = nodePosition(scene, topic.node, 0, [0, 0]);
      return [x * zoom + width / 2, y * zoom + height / 2] as const;
    }),
    zoom, width, height, cover, taken: [], selected,
    text: (t) => ({ name: `Synthetic topic ${t}`, sub: t % 10 === 9 }),
    measure: (name) => name.length * 7,
  });
  for (const zoom of [0.3, 0.8, 2]) {
    const titles = placed(zoom, { right: 384, bottom: 0 });
    assert.ok(titles.length > 0 && titles.length <= Math.floor(((width - 384) * height) / 26_000) + 1);
    titles.forEach(({ box: [x, y, w, h] }, i) => {
      assert.ok(x >= 0 && y >= 0 && x + w <= width - 384 && y + h <= height, "whole and beside the card");
      for (const { box: o } of titles.slice(i + 1)) {
        assert.ok(!(x < o[0] + o[2] && o[0] < x + w && y < o[1] + o[3] && o[1] < y + h), "titles overlap");
      }
    });
  }
  assert.ok(placed(0.3).length < scene.topics.length / 2, "far away only some topics are named");
});

// ---- engine -------------------------------------------------------------

function stage(options: { reducedMotion?: boolean; webgl?: boolean; count?: number } = {}) {
  const dom = new JSDOM("<!doctype html><div id=host></div>");
  const win = dom.window as unknown as Window & typeof globalThis;
  const doc = win.document;
  let time = 1_000;
  const queue = new Map<number, (t: number) => void>();
  let next = 1;
  Object.defineProperty(win, "performance", { value: { now: () => time } });
  win.requestAnimationFrame = (callback) => { queue.set(next, callback); return next++; };
  win.cancelAnimationFrame = (handle) => { queue.delete(handle); };
  win.HTMLCanvasElement.prototype.getContext = (() => null) as never;
  const host = doc.getElementById("host")!;
  const size = { width: 1000, height: 600 };
  host.getBoundingClientRect = () => ({ left: 0, top: 0, ...size }) as DOMRect;
  const resize = (width: number, height: number) => {
    Object.assign(size, { width, height });
    win.dispatchEvent(new win.Event("resize"));
  };
  let lose = () => {};
  const ratios: [string, number][] = [];
  /** Advances the clock one frame at a time. */
  const run = (ms: number, frame = 16) => {
    for (let passed = 0; passed < ms; passed += frame) {
      time += frame;
      const due = [...queue.values()];
      queue.clear();
      for (const callback of due) callback(time);
    }
  };
  const log: string[] = [];
  const renderer = (name: string): RendererFactory => (_canvas, _scene, _colors, onLost) => {
    if (name === "full" && options.webgl === false) return null;
    if (name === "full") lose = onLost;
    const made: LivingRenderer = {
      resize: (_width, _height, dpr) => { ratios.push([name, dpr]); },
      draw: () => { log.push(name); },
      offsetsChanged() {},
      filterChanged: (ids) => { log.push(`filter ${name} ${[...ids].length}`); },
      destroy: () => { log.push(`destroy ${name}`); },
    };
    return made;
  };
  const columns = livingMapColumns(livingMapFixture(options.count ?? 600));
  const scene = buildLivingScene(asLivingChats(columns));
  const modes: [LivingMode, LightReason][] = [];
  const selected: number[] = [];
  const engine = createLivingEngine({
    host, scene, reducedMotion: options.reducedMotion ?? false,
    text: { newest: "n", before: (year) => String(year), topic: (t) => ({ name: `t${t}`, sub: false }) },
    onHover() {}, onSelect: (node) => selected.push(node), onMode: (mode, reason) => modes.push([mode, reason]),
    createFull: renderer("full"), createLight: renderer("light"),
  });
  const pointer = (type: string, x: number, y: number) => {
    const event = new win.MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true });
    Object.defineProperty(event, "pointerId", { value: 1 });
    host.dispatchEvent(event);
  };
  const count = (name: string) => log.filter((entry) => entry === name).length;
  return {
    win, doc, host, engine, scene, run, queue, log, count, modes, selected, pointer, resize, ratios,
    lose: () => lose(),
  };
}

function hide(view: ReturnType<typeof stage>, hidden: boolean): void {
  Object.defineProperty(view.doc, "visibilityState", { configurable: true, value: hidden ? "hidden" : "visible" });
  view.doc.dispatchEvent(new view.win.Event("visibilitychange"));
}

test("WP43: every frame while used, about 30 a second after 4 s, nothing while hidden or paused", () => {
  const view = stage();
  view.run(1_000);
  assert.ok(view.count("full") >= 55);
  view.run(4_000);
  view.log.length = 0;
  view.run(960);
  assert.ok(view.count("full") >= 25 && view.count("full") <= 33, `idle drew ${view.count("full")}`);

  hide(view, true);
  view.log.length = 0;
  view.run(2_000);
  assert.equal(view.count("full"), 0);
  assert.equal(view.engine.stats().running, false);
  hide(view, false);
  view.run(200);
  assert.ok(view.count("full") > 0);

  view.engine.pause();
  view.log.length = 0;
  view.run(1_000);
  assert.equal(view.count("full"), 0);
  view.engine.resume();
  view.run(100);
  assert.ok(view.count("full") > 0);
  view.engine.destroy();
});

test("WP43: Light draws only on change, and is chosen for reduced motion, no WebGL2 or slow frames", () => {
  const still = stage({ reducedMotion: true });
  assert.deepEqual(still.modes.at(-1), ["light", "reducedMotion"]);
  still.run(500);
  still.log.length = 0;
  still.run(2_000);
  assert.equal(still.count("light"), 0, "nothing changed, nothing drawn");
  still.engine.zoomBy(2);
  still.run(100);
  assert.equal(still.count("light"), 1);
  still.engine.setMode("full");
  assert.deepEqual(still.modes.at(-1), ["full", null]);

  const none = stage({ webgl: false });
  assert.deepEqual(none.modes.at(-1), ["light", "noWebgl"]);
  assert.equal(none.engine.canMove(), false);
  none.engine.setMode("full");
  assert.equal(none.engine.mode(), "light");

  const slow = stage();
  slow.run(2_400, 50);
  assert.deepEqual(slow.modes.at(-1), ["light", "slow"]);
  slow.engine.setMode("full");
  slow.run(5_000, 50);
  assert.equal(slow.engine.mode(), "full", "the person's choice stands");

  const fine = stage();
  fine.run(3_000, 16);
  assert.equal(fine.engine.mode(), "full");
  for (const view of [still, none, slow, fine]) view.engine.destroy();
});

test("WP43: a click selects, a pull moves the point and it swings back to its place", () => {
  const view = stage();
  view.run(100);
  const [x, y] = view.engine.screenOf(0);
  view.pointer("pointerdown", x, y);
  view.pointer("pointerup", x, y);
  assert.deepEqual(view.selected, [0]);

  const before = view.engine.screenOf(0);
  view.pointer("pointerdown", before[0], before[1]);
  view.pointer("pointermove", before[0] + 120, before[1] - 60);
  view.run(600);
  const pulled = view.engine.screenOf(0);
  assert.ok(Math.hypot(pulled[0] - before[0] - 120, pulled[1] - before[1] + 60) < 8, "the point follows the hand");
  view.pointer("pointerup", before[0] + 120, before[1] - 60);
  view.run(6_000);
  const back = view.engine.screenOf(0);
  assert.ok(Math.hypot(back[0] - before[0], back[1] - before[1]) < 2, "and returns");
  assert.deepEqual(view.selected, [0], "a pull is not a click");
  view.engine.destroy();
  assert.equal(view.host.querySelectorAll("canvas").length, 0);
  assert.equal(view.queue.size, 0);
  assert.ok(view.scene.nodes.every((value) => value === 0), "places leave memory with the page");
});

test("WP43: an untouched map refits to a new size; a moved or zoomed one keeps its view", () => {
  const view = stage();
  const first = view.engine.camera().z;
  view.resize(1900, 1000);
  const grown = view.engine.camera().z;
  assert.ok(grown > first * 1.4, `refitted: ${first} to ${grown}`);
  view.engine.zoomBy(2);
  const chosen = view.engine.camera();
  view.resize(1000, 600);
  assert.deepEqual(view.engine.camera(), chosen);
  view.engine.fit();
  view.resize(1900, 1000);
  assert.equal(view.engine.camera().z, grown, "Show all makes it untouched again");
  view.pointer("pointerdown", 5, 5);
  view.pointer("pointermove", 85, 45);
  view.pointer("pointerup", 85, 45);
  const dragged = view.engine.camera();
  view.resize(1000, 600);
  assert.deepEqual(view.engine.camera(), dragged);
  view.engine.destroy();
});

test("WP43: after a lost graphics context Moving can be chosen again", () => {
  const view = stage();
  view.lose();
  assert.deepEqual(view.modes.at(-1), ["light", "lost"]);
  assert.equal(view.engine.canMove(), true);
  view.engine.setMode("full");
  assert.deepEqual(view.modes.at(-1), ["full", null]);
  view.engine.destroy();
});

test("WP43: Light chosen automatically uses the Light pixel ratio", () => {
  const view = stage();
  Object.defineProperty(view.win, "devicePixelRatio", { value: 2 });
  view.run(2_400, 50);
  assert.equal(view.engine.lightReason(), "slow");
  assert.deepEqual(view.ratios.at(-1), ["light", 1]);
  view.engine.setMode("full");
  assert.deepEqual(view.ratios.at(-1), ["full", 2]);
  view.engine.destroy();
});

test("WP44: a pulled sun takes its chats along, near ones more; linked points follow", () => {
  const scene = buildLivingScene(asLivingChats(livingMapColumns(livingMapFixture(9_000))));
  const topic = scene.topics[0]!;
  const { shares } = grab(scene, topic.node, 40);
  assert.equal(shares.get(topic.node), 1);
  const sun = nodePosition(scene, topic.node, 40, [0, 0]);
  const byDistance = topic.members.map((member) => {
    const at = nodePosition(scene, member, 40, [0, 0]);
    return { share: shares.get(member)!, distance: Math.hypot(at[0] - sun[0], at[1] - sun[1]) };
  }).sort((a, b) => a.distance - b.distance);
  for (const entry of byDistance) assert.ok(entry.share >= 0.57 - 1e-9 && entry.share <= 0.92 + 1e-9);
  assert.ok(byDistance[0]!.share > byDistance.at(-1)!.share);
  const linked = scene.links.findIndex((node, k) => k % 3 === 0 && !topic.members.includes(node));
  const from = scene.links[linked]!;
  const to = scene.links[linked + 1]!;
  assert.ok(grab(scene, from, 40).shares.get(to)! >= 0.32, "the other end of a line follows");
});

// ---- page ---------------------------------------------------------------

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function page(t: TestContext, invoke: Invoke) {
  const dom = new JSDOM("<!doctype html><main id=main></main>", { pretendToBeVisual: true });
  const win = dom.window as unknown as Window & typeof globalThis;
  const doc = win.document;
  win.HTMLCanvasElement.prototype.getContext = (() => null) as never;
  win.HTMLElement.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 600 }) as DOMRect;
  const renderer: RendererFactory = () => ({ resize() {}, draw() {}, offsetsChanged() {}, filterChanged() {}, destroy() {} });
  const details: (string | null)[] = [];
  const i18n = createI18nController({ initialLocale: "en" });
  const handle = createLivingMapPage({
    doc, i18n, invoke, createFull: renderer, createLight: renderer,
    setDetail: (detail) => details.push(detail?.title ?? null),
  });
  doc.getElementById("main")!.append(handle.element);
  t.after(() => { handle.destroy(); dom.window.close(); });
  const key = (name: string) => handle.element.querySelector(".ui2-living-stage")!
    .dispatchEvent(new win.KeyboardEvent("keydown", { key: name, bubbles: true }));
  const button = (label: string) => Array.from(handle.element.querySelectorAll("button"))
    .find((entry) => entry.textContent?.trim() === label)!;
  return { doc, i18n, handle, details, key, button };
}

test("WP43: card, then the existing reader, then back to the same view", async (t) => {
  const columns = livingMapColumns(livingMapFixture(600));
  const calls: string[] = [];
  const view = page(t, (async (command: string, args: { id?: string }) => {
    calls.push(command);
    if (command === "read_living_map") return columns;
    if (command === "read_conversation") {
      return {
        summary: { id: args.id, provider: "chatgpt", conversation_id: "c", title: columns.titles[1],
          source_url: "", captured_at: "2026-12-31T00:00:00Z", message_count: 0, snapshot_count: 1,
          completeness: "complete", warnings: [] },
        capture: { title: columns.titles[1], messages: [], warnings: [] },
      };
    }
    return command === "list_snapshots" ? [] : null;
  }) as Invoke);
  await settle();
  view.key("PageDown");
  view.key("PageDown");
  view.key("Enter");
  const card = view.handle.element.querySelector(".ui2-living-card")!;
  assert.equal(card.querySelector("h2")!.textContent, columns.titles[1]);
  assert.match(card.textContent!, /Not curated yet/);
  assert.match(card.textContent!, /Last message/);

  view.handle.engine()!.setCamera({ x: 12, y: -7, z: 2.5 });
  view.button("Show full chat").click();
  await settle();
  assert.ok(view.handle.element.querySelector(".ui2-chats-reader"), "the existing reader");
  assert.equal(view.handle.element.querySelector<HTMLElement>(".ui2-living-view")!.hidden, true);
  assert.equal(view.details.at(-1), columns.titles[1]);
  assert.ok(calls.includes("read_conversation"));

  view.button("Back to the map").click();
  assert.equal(view.handle.element.querySelector(".ui2-chats-reader"), null);
  assert.deepEqual(view.handle.engine()!.camera(), { x: 12, y: -7, z: 2.5 });
  assert.equal(view.details.at(-1), null);
  assert.ok(view.handle.element.querySelector(".ui2-living-card"), "the card is still open");

  view.i18n.setLocale("id");
  assert.match(view.handle.element.textContent!, /Belum dikurasi/);
  view.handle.destroy();
});

const CHAT_CARD = {
  total: 3,
  not_curated: 0,
  notes: [
    { kind: "decision", title: "Water at dawn", summary: "Beds get water at six.", why: "Less is lost to heat.",
      superseded: false, replaced_by: null, quotes: ["let us water at six"] },
    { kind: "question", title: "Which hose?", summary: "", why: null, superseded: false, replaced_by: null, quotes: [] },
    { kind: "decision", title: "Water at noon", summary: "", why: null, superseded: true,
      replaced_by: "Water at dawn", quotes: ["noon is fine"] },
  ],
};

test("WP44: a chat's card says what applies, why, what is open and its links; its topic's card counts", async (t) => {
  const columns = livingMapColumns(livingMapFixture(600));
  const calls: [string, unknown][] = [];
  const view = page(t, (async (command: string, args: unknown) => {
    calls.push([command, args]);
    if (command === "read_living_card") return CHAT_CARD;
    if (command === "read_living_topic") return { total: 1, not_curated: 2, notes: [CHAT_CARD.notes[0]] };
    return columns;
  }) as Invoke);
  await settle();
  // The first curated chat that has a line, reached with the keyboard.
  const node = columns.state.findIndex((state, i) => state > 0 && columns.link_from.includes(i));
  view.key("Home");
  for (let i = 0; i < node; i += 1) view.key("PageDown");
  view.key("Enter");
  await settle();
  const card = () => view.handle.element.querySelector<HTMLElement>(".ui2-living-card")!;
  assert.equal(view.doc.activeElement, card().querySelector("h2"), "the keyboard is on the card");
  const text = card().textContent!;
  for (const part of ["What applies now", "Water at dawn", "Why", "Less is lost to heat.", "Open questions",
    "Which hose?", "Replaced by “Water at dawn”", "let us water at six", "Connected", "Show full chat"]) {
    assert.ok(text.includes(part), part);
  }
  assert.equal(card().querySelector("details")!.open, false, "a quote is one click away");
  const topic = columns.topic[node]!;
  assert.ok(text.includes(`Topic: ${columns.topic_names[topic]}`));
  assert.ok(!text.includes(columns.ids[node]!) && !/supersedes|depends_on|supported_in/.test(text));
  assert.deepEqual(calls.find(([name]) => name === "read_living_card")![1], { id: columns.ids[node] });

  view.button(`Topic: ${columns.topic_names[topic]}`).click();
  await settle();
  const members = columns.topic.filter((entry) => entry === topic).length;
  assert.equal(card().querySelector("h2")!.textContent, columns.topic_names[topic]);
  assert.ok(card().textContent!.includes(`In this topic: ${members} chats`));
  assert.ok(card().textContent!.includes("Not curated yet: 2 chats"));
  assert.deepEqual(calls.find(([name]) => name === "read_living_topic")![1], { topic: columns.topic_keys[topic] });

  view.i18n.setLocale("id");
  assert.ok(card().textContent!.includes("Yang berlaku sekarang"));
  view.handle.destroy();
  assert.equal(view.doc.body.textContent, "");
});

test("WP44: published notes move their chats to the topic without a reload", async (t) => {
  const columns = livingMapColumns(livingMapFixture(600));
  // The same map before one of its curated chats had notes.
  const moved = columns.state.findIndex((state) => state > 0);
  const before = {
    ...columns,
    topic: columns.topic.map((topic, i) => (i === moved ? -1 : topic)),
    state: columns.state.map((state, i) => (i === moved ? 0 : state)),
  };
  let answer = before;
  // A fresh copy each time, as an answer over IPC is.
  const view = page(t, (async () => structuredClone(answer)) as Invoke);
  await settle();
  const engine = view.handle.engine()!;
  engine.setMode("full");
  view.key("Home");
  for (let i = 0; i < moved; i += 1) view.key("PageDown");
  view.key("Enter");
  assert.match(view.handle.element.textContent!, /Not curated yet/);
  engine.pause();
  const camera = engine.camera();
  answer = columns;
  await view.handle.refresh();
  assert.equal(view.handle.engine(), engine, "the same map, not a new one");
  assert.deepEqual(engine.camera().z > 0 && camera.z > 0, true);
  assert.equal(engine.selected(), moved, "the chosen chat stays chosen");
  assert.ok(!/Not curated yet/.test(view.handle.element.querySelector(".ui2-living-card")!.textContent!));
  const start = engine.screenOf(moved);
  engine.resume();
  await new Promise((resolve) => setTimeout(resolve, 2_600));
  const end = engine.screenOf(moved);
  assert.ok(Math.hypot(end[0] - start[0], end[1] - start[1]) > 5, "it travelled");
});

test("WP44: year labels move along the ring off topic clusters, or are omitted", () => {
  const scene = buildLivingScene(asLivingChats(livingMapColumns(livingMapFixture(9_000))));
  const ring = scene.rings[0]!;
  const [width, height, cx, cy, zoom] = [1200, 800, 600, 400, 0.5];
  const base = {
    scene: { ...scene, rings: [ring], topics: [] },
    cx, cy, suns: [], zoom, width, height, cover: { right: 0, bottom: 0 }, taken: [],
    text: (year: number) => `Before ${year}`,
    measure: (label: string) => label.length * 7,
  };
  const clear = placeYearLabels(base);
  assert.equal(clear.length, 1);
  assert.equal(clear[0]!.x, cx, "clear ring keeps label at top");
  assert.ok(clear[0]!.y < cy);

  // Place one topic cluster right at the top of the ring.
  const topY = cy - ring.radius * zoom * 0.74 - 13;
  const blockedTopTopic = { node: scene.chats, members: [], extent: 50, hue: 0 };
  const moved = placeYearLabels({
    ...base,
    scene: { ...scene, rings: [ring], topics: [blockedTopTopic] },
    suns: [[cx, topY]],
  });
  assert.equal(moved.length, 1);
  assert.notEqual(moved[0]!.x, cx, "label moved off the topic at top");
  const box = moved[0]!.box;
  const qx = Math.max(box[0], Math.min(cx, box[0] + box[2]));
  const qy = Math.max(box[1], Math.min(topY, box[1] + box[3]));
  const erx = 50 * zoom + 6;
  const ery = 50 * 0.74 * zoom + 6;
  assert.ok(((qx - cx) / erx) ** 2 + ((qy - topY) / ery) ** 2 >= 1, "clear of the topic ellipse");

  // Surround the entire ring with large topic clusters.
  const ringSuns = Array.from({ length: 12 }, (_, k) => {
    const a = (k / 12) * Math.PI * 2;
    return [cx + Math.cos(a) * ring.radius * zoom, cy + Math.sin(a) * ring.radius * zoom * 0.74] as const;
  });
  const wallTopics = ringSuns.map((_, k) => ({ node: scene.chats + k, members: [], extent: 300, hue: 0 }));
  const omitted = placeYearLabels({
    ...base,
    scene: { ...scene, rings: [ring], topics: wallTopics },
    suns: ringSuns,
  });
  assert.equal(omitted.length, 0, "label omitted when no free spot exists");
});

test("WP44: filtering updates the existing renderer without creating a new one, in both modes", () => {
  for (const reducedMotion of [false, true]) {
    const mode = reducedMotion ? "light" : "full";
    const view = stage({ reducedMotion });
    view.run(50);
    view.log.length = 0;

    view.engine.setFilter((node) => node < 10);
    view.run(50);
    assert.equal(view.count(`destroy ${mode}`), 0, `${mode}: no renderer destroyed`);
    assert.ok(view.log.some((entry) => entry.startsWith(`filter ${mode} `)), `${mode}: filterChanged called`);
    assert.ok(view.count(mode) > 0, `${mode}: redrew`);

    view.log.length = 0;
    view.engine.setFilter((node) => node < 25);
    view.run(50);
    assert.equal(view.count(`destroy ${mode}`), 0, `${mode}: second filter reuses renderer`);
    assert.ok(view.log.some((entry) => entry === `filter ${mode} 15`), `${mode}: only the 15 changed nodes sent`);

    view.log.length = 0;
    view.engine.setFilter(null);
    view.run(50);
    assert.equal(view.count(`destroy ${mode}`), 0, `${mode}: clearing filter reuses renderer`);
    assert.ok(view.log.some((entry) => entry.startsWith(`filter ${mode} `)), `${mode}: clearing sent changed nodes`);
    view.engine.destroy();
  }
});

test("WP44: refreshing with a filter active still lets published chats travel", async (t) => {
  const columns = livingMapColumns(livingMapFixture(600));
  const moved = columns.state.findIndex((state) => state > 0);
  const before = {
    ...columns,
    topic: columns.topic.map((topic, i) => (i === moved ? -1 : topic)),
    state: columns.state.map((state, i) => (i === moved ? 0 : state)),
  };
  let answer = before;
  const view = page(t, (async () => structuredClone(answer)) as Invoke);
  await settle();
  const engine = view.handle.engine()!;
  engine.setMode("full");
  view.handle.filter(columns.titles[moved]!.slice(0, 6), null);
  engine.pause();
  answer = columns;
  await view.handle.refresh();
  assert.equal(view.handle.engine(), engine, "same engine");
  const start = engine.screenOf(moved);
  engine.resume();
  await new Promise((resolve) => setTimeout(resolve, 2_600));
  const end = engine.screenOf(moved);
  assert.ok(Math.hypot(end[0] - start[0], end[1] - start[1]) > 5, "filtered chat still travelled");
});

test("WP44: refreshing to an empty map closes the card, destroys the engine, wipes old data and shows empty state", async (t) => {
  const columns = livingMapColumns(livingMapFixture(600));
  const empty = {
    ids: [], titles: [], apps: [], app: [], date_ms: [], date_source: [], private: [], state: [], topic: [],
    topic_keys: [], topic_names: [], topic_order: [], topic_parent: [], link_from: [], link_to: [], link_kind: [],
    total: 0,
  };
  let answer: unknown = columns;
  let resolveCard: (value: unknown) => void = () => {};
  const view = page(t, ((command: string) => {
    if (command === "read_living_card") {
      return new Promise((resolve) => { resolveCard = resolve as (value: unknown) => void; });
    }
    return Promise.resolve(structuredClone(answer));
  }) as Invoke);
  await settle();
  const curated = columns.state.findIndex((state) => state > 0);
  view.key("Home");
  for (let i = 0; i < curated; i += 1) view.key("PageDown");
  view.key("Enter");
  assert.ok(view.handle.element.querySelector(".ui2-living-card"), "card opened");
  assert.ok(view.handle.element.textContent!.includes(columns.titles[curated]!), "title shown");

  const oldEngine = view.handle.engine()!;
  answer = empty;
  await view.handle.refresh();
  assert.equal(view.handle.engine(), null, "engine destroyed");
  assert.equal(view.handle.element.querySelector(".ui2-living-card"), null, "card closed");
  assert.equal(view.handle.element.querySelector(".ui2-living-toolbar")!.children.length, 0, "toolbar cleared");
  assert.equal(view.handle.element.querySelector<HTMLElement>(".ui2-living-stage")!.hidden, true, "stage hidden");
  assert.ok(!view.handle.element.textContent!.includes(columns.titles[curated]!), "old title wiped from DOM");
  assert.equal(view.handle.topics().length, 0, "topics wiped");
  assert.match(view.handle.element.textContent!, /No chats yet/, "empty state shown");

  // A late card answer from before the wipe changes nothing.
  resolveCard({ total: 1, not_curated: 0, notes: [{ kind: "decision", title: "Leaked note", summary: "", why: null, superseded: false, replaced_by: null, quotes: [] }] });
  await settle();
  assert.ok(!view.handle.element.textContent!.includes("Leaked note"), "late card answer dropped");
  assert.equal(view.handle.element.querySelector(".ui2-living-card"), null);
  assert.notEqual(oldEngine.stats().running, true);

  // Subsequent non-empty refresh loads cleanly again.
  answer = columns;
  await view.handle.refresh();
  assert.ok(view.handle.engine(), "engine rebuilt when chats return");
  assert.equal(view.handle.element.querySelector<HTMLElement>(".ui2-living-stage")!.hidden, false);
});

test("WP44: card header and Show full chat stay outside the scrollable body", async (t) => {
  const columns = livingMapColumns(livingMapFixture(600));
  const view = page(t, (async (command: string) => (command === "read_living_card" ? CHAT_CARD : columns)) as Invoke);
  await settle();
  const node = columns.state.findIndex((state) => state > 0);
  view.key("Home");
  for (let i = 0; i < node; i += 1) view.key("PageDown");
  view.key("Enter");
  await settle();
  const card = view.handle.element.querySelector<HTMLElement>(".ui2-living-card")!;
  const children = Array.from(card.children).map((el) => el.className);
  assert.deepEqual(children, ["ui2-living-card-head", "ui2-living-card-body", "ui2-living-card-foot"]);
  assert.ok(card.querySelector(".ui2-living-card-foot .ui2-living-open"), "button lives in footer");
  assert.ok(card.querySelector(".ui2-living-card-body .ui2-living-list"), "notes live in scrollable body");

  const css = readFileSync(path.join(ROOT, "src/ui2/constellation/living/living.css"), "utf8");
  assert.match(css, /\.ui2-living-card\s*\{[^}]*overflow:\s*hidden/);
  assert.match(css, /\.ui2-living-card-body\s*\{[^}]*overflow-y:\s*auto/);
  assert.doesNotMatch(css, /\.ui2-living-card-body\s*\{[^}]*linear-gradient/);
  assert.match(css, /\.ui2-living-card-foot\s*\{[^}]*flex:\s*0 0 auto/);
});

test("WP44: line meanings open where a card would, by keyboard, and close again", async (t) => {
  const view = page(t, (async () => livingMapColumns(livingMapFixture(600))) as Invoke);
  await settle();
  view.button("Line meanings").click();
  const legend = view.handle.element.querySelector<HTMLElement>(".ui2-living-card")!;
  for (const word of ["Related", "Continues", "Replaced", "Supports", "Conflicts", "Hollow ring"]) {
    assert.ok(legend.textContent!.includes(word), word);
  }
  const rows = Array.from(legend.querySelectorAll(".ui2-living-legend-row"));
  assert.equal(rows.length, 5);
  for (const row of rows) {
    assert.ok(row.textContent!.includes(": "), `expected colon separator in: ${row.textContent}`);
    assert.ok(!row.textContent!.includes(" — "), `unexpected em dash in: ${row.textContent}`);
  }
  assert.equal(view.doc.activeElement, legend.querySelector("h2"));
  view.key("Escape");
  assert.equal(view.handle.element.querySelector(".ui2-living-card"), null);
  assert.equal(view.button("Line meanings").getAttribute("aria-expanded"), "false");
});

test("WP43: Lock clears every title from the page, and a late answer does nothing", async (t) => {
  const columns = livingMapColumns(livingMapFixture(600));
  const view = page(t, (async () => columns) as Invoke);
  await settle();
  view.key("PageDown");
  view.key("Enter");
  assert.ok(view.doc.body.textContent!.includes(columns.titles[0]!));
  const element = view.handle.element;
  view.handle.destroy();
  assert.equal(view.doc.body.textContent, "");
  assert.equal(element.textContent, "");
  assert.equal(element.querySelectorAll("canvas").length, 0);
  assert.equal(view.handle.engine(), null);

  let answer: (value: unknown) => void = () => {};
  const late = page(t, (() => new Promise((resolve) => { answer = resolve as (value: unknown) => void; })) as Invoke);
  late.handle.destroy();
  answer(columns);
  await settle();
  assert.equal(late.doc.body.textContent, "");
  assert.equal(late.handle.element.querySelectorAll("canvas").length, 0);
  assert.equal(late.handle.engine(), null);
});

test("WP43: one rule puts the card below or beside, and the chosen point stays clear of it", async (t) => {
  const columns = livingMapColumns(livingMapFixture(600));
  const view = page(t, (async () => columns) as Invoke);
  await settle();
  const win = view.doc.defaultView!;
  const surface = view.handle.element.querySelector<HTMLElement>(".ui2-living-stage")!;
  const size = { width: 1000, height: 600 };
  surface.getBoundingClientRect = () => ({ left: 0, top: 0, ...size }) as DOMRect;
  Object.defineProperty(surface, "clientWidth", { get: () => size.width });
  Object.defineProperty(surface, "clientHeight", { get: () => size.height });
  win.dispatchEvent(new win.Event("resize"));
  view.key("PageDown");
  view.key("Enter");
  for (const width of [1100, 900, 760, 721, 720, 500, 1000]) {
    size.width = width;
    win.dispatchEvent(new win.Event("resize"));
    const engine = view.handle.engine()!;
    const [x, y] = engine.screenOf(engine.selected());
    assert.equal(surface.dataset.card, width > 720 ? "side" : "bottom", `at ${width}`);
    if (width > 720) assert.ok(x < width - 372, `point ${x} is left of the card at ${width}`);
    else assert.ok(y < 600 - 0.56 * 600 - 12, `point ${y} is above the card at ${width}`);
  }
  const css = readFileSync(path.join(ROOT, "src/ui2/constellation/living/living.css"), "utf8");
  assert.ok(!css.includes("@media"), "no second rule by window width");
});

test("WP43: choosing Moving or Light keeps the keyboard on that control", async (t) => {
  const view = page(t, (async () => livingMapColumns(livingMapFixture(600))) as Invoke);
  await settle();
  for (const label of ["Light", "Moving"]) {
    const control = view.button(label);
    control.focus();
    control.click();
    assert.notEqual(view.doc.activeElement, view.doc.body);
    assert.equal(view.doc.activeElement?.textContent, label);
    assert.equal(view.doc.activeElement?.getAttribute("aria-checked"), "true");
  }
});

test("WP43: a failed read says so and can be tried again", async (t) => {
  let fail = true;
  const view = page(t, (async () => {
    if (fail) throw new Error("synthetic");
    return livingMapColumns(livingMapFixture(600));
  }) as Invoke);
  await settle();
  assert.match(view.handle.element.textContent!, /could not be loaded/);
  assert.ok(!view.handle.element.textContent!.includes("synthetic"), "no raw error");
  fail = false;
  view.button("Try again").click();
  await settle();
  assert.equal(view.handle.element.querySelector<HTMLElement>(".ui2-living-stage")!.hidden, false);
  view.handle.destroy();
});

// ---- the living map is the Constellation page ---------------------------

test("WP44: the living map is the production page, and the old canvas map is gone", async () => {
  const { build } = await import("vite");
  const result = await build({ root: ROOT, logLevel: "silent", build: { write: false } });
  const outputs = (Array.isArray(result) ? result : [result]).flatMap((entry) => ("output" in entry ? entry.output : []));
  const text = outputs
    .map((file) => (file.type === "chunk" ? file.code : typeof file.source === "string" ? file.source : ""))
    .join("\n");
  for (const marker of ["read_living_map", "read_living_card", "ui2-living-stage", "uOffsets"]) {
    assert.ok(text.includes(marker), `${marker} is in production`);
  }
  for (const marker of ["ui2-constellation-canvas", "livingMap.switch"]) {
    assert.ok(!text.includes(marker), `${marker} is gone`);
  }
});
