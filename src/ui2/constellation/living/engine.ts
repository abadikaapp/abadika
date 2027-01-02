/**
 * MP-WP43: camera, hands, motion and the lifecycle of the living map. It knows
 * numbers only: titles stay with the page, which is told which point is meant.
 *
 * Moving ("full") draws with WebGL2 every frame, about 30 a second after 4 s
 * without input, and stops while the window is hidden or the engine is paused.
 * Light draws on Canvas 2D only when something changed.
 */
import { createGlRenderer } from "./gl-renderer.js";
import {
  NODE_STRIDE, TILT, ZOOM_MAX, ZOOM_MIN, nodePosition, type LivingScene, FILTERED_OUT,
} from "./layout.js";
import { createLightRenderer } from "./light-renderer.js";
import { drawOverlay, type OverlayText } from "./overlay.js";
import { grab, settle, stepSprings, type Pull } from "./springs.js";
import {
  readLivingColors, type LivingCamera, type LivingColors, type LivingFrame, type LivingRenderer, type RendererFactory,
} from "./view.js";

export type LivingMode = "full" | "light";
/** Why Light was chosen without being asked. */
export type LightReason = "reducedMotion" | "noWebgl" | "lost" | "slow" | null;

export const IDLE_AFTER_MS = 4_000;
const IDLE_FRAME_MS = 31;
const SLOW_SAMPLE_MS = 2_000;
const SLOW_FRAME_MS = 33;
const CLICK_SLACK = 6;
const HIT_PIXELS = 9;
/** A small topic is not blown up past this. */
const FOCUS_ZOOM_MAX = 4;
/** How long a chat travels to its topic, and how much later the next one starts. */
export const TRAVEL_SECONDS = 1.8;
const TRAVEL_STAGGER = 0.03;
const TRAVEL_STAGGER_MAX = 3;

export interface LivingEngineOptions {
  host: HTMLElement;
  scene: LivingScene;
  text: OverlayText;
  reducedMotion: boolean;
  onHover(node: number, x: number, y: number): void;
  onSelect(node: number): void;
  onMode(mode: LivingMode, reason: LightReason): void;
  /** The map has a new size (and was refitted, if nobody had moved it). */
  onResize?(): void;
  /** Test seams. */
  createFull?: RendererFactory;
  createLight?: RendererFactory;
}

export interface LivingEngine {
  mode(): LivingMode;
  lightReason(): LightReason;
  canMove(): boolean;
  setMode(mode: LivingMode): void;
  fit(): void;
  select(node: number): void;
  selected(): number;
  /**
   * The map changed (notes were published). `previous[i]` is the old node of new
   * node `i`, or -1. In Moving every point travels from where it was.
   */
  update(next: LivingScene, previous: Int32Array): void;
  /** Draws what `shown` leaves out faint, without its lines; null shows all. */
  setFilter(shown: ((node: number) => boolean) | null): void;
  /** The part under the card: titles stay out of it. */
  setCover(right: number, bottom: number): void;
  /** Brings a whole topic into the part of the map that is not covered. */
  focusTopic(t: number, right?: number, bottom?: number): void;
  /** Moves the view so the point is on screen, left of `rightInset` pixels. */
  reveal(node: number, rightInset?: number, bottomInset?: number): void;
  camera(): LivingCamera;
  setCamera(camera: LivingCamera): void;
  screenOf(node: number): [number, number];
  zoomBy(factor: number): void;
  panBy(dx: number, dy: number): void;
  /** The map is behind something else: draw nothing until resumed. */
  pause(): void;
  resume(): void;
  /** Draws again (the language of the labels changed). */
  redraw(): void;
  /** For measurements and pictures. */
  setPhase(seconds: number): void;
  stats(): { draws: number; running: boolean };
  destroy(): void;
}

export function createLivingEngine(options: LivingEngineOptions): LivingEngine {
  const { host, text } = options;
  let scene = options.scene;
  const doc = host.ownerDocument;
  const win = doc.defaultView!;
  const now = (): number => win.performance.now();
  const schedule: (callback: (time: number) => void) => number = win.requestAnimationFrame
    ? (callback) => win.requestAnimationFrame(callback)
    : (callback) => win.setTimeout(() => callback(now()), 16) as unknown as number;
  const unschedule = (handle: number): void => {
    if (win.cancelAnimationFrame) win.cancelAnimationFrame(handle);
    else win.clearTimeout(handle);
  };

  const createFull = options.createFull ?? createGlRenderer;
  const createLight = options.createLight ?? createLightRenderer;
  const colors: LivingColors = readLivingColors(host);
  const font = win.getComputedStyle(host).fontFamily || "sans-serif";

  let points = doc.createElement("canvas");
  points.className = "ui2-living-points";
  const overlay = doc.createElement("canvas");
  overlay.className = "ui2-living-overlay";
  overlay.setAttribute("aria-hidden", "true");
  host.append(points, overlay);
  const labels = overlay.getContext("2d");

  let renderer: LivingRenderer | null = null;
  let mode: LivingMode = "full";
  let reason: LightReason = null;
  let webgl = true;
  let chosen = false;
  const camera: LivingCamera = { x: 0, y: 0, z: 1 };
  let width = 1;
  let height = 1;
  let dpr = 1;
  let phase = 0;
  let selected = -1;
  let hover = -1;
  const cover = { right: 0, bottom: 0 };
  let offsets = new Float32Array(scene.count * 2);
  const active = new Map<number, [number, number]>();
  let pull: Pull | null = null;
  let pullOrigin: [number, number] = [0, 0];
  /** Points on their way to a new place: how far each started from it. */
  let travel: { start: number; ids: number[]; from: number[]; delay: number[]; until: number } | null = null;
  let fade = 1;

  let handle = 0;
  let last = 0;
  let lastDraw = 0;
  let lastInput = now();
  let dirty = true;
  let paused = false;
  let destroyed = false;
  let draws = 0;
  /** The person moved or zoomed the map: a new size keeps their view. */
  let moved = false;
  let sample: number[] | null = [];
  let sampleStart = 0;

  const hidden = (): boolean => doc.visibilityState === "hidden";
  const running = (): boolean => !destroyed && !paused && !hidden();

  function request(): void {
    if (!handle && running()) handle = schedule(frame);
  }

  function invalidate(): void {
    dirty = true;
    request();
  }

  function stop(): void {
    if (handle) unschedule(handle);
    handle = 0;
    last = 0;
    if (sample) {
      sample = [];
      sampleStart = 0;
    }
  }

  function current(): LivingFrame {
    return { camera, width, height, dpr, phase, offsets, fade };
  }

  function draw(): void {
    if (!renderer) return;
    const state = current();
    renderer.draw(state);
    if (labels) drawOverlay(labels, scene, state, colors, text, { glow: mode === "full", selected, font, cover });
    draws += 1;
  }

  function stepTravel(time: number): void {
    if (!travel) return;
    const passed = (time - travel.start) / 1000;
    travel.ids.forEach((node, k) => {
      const done = Math.min(1, Math.max(0, (passed - travel!.delay[k]!) / TRAVEL_SECONDS));
      const left = 1 - done * done * (3 - 2 * done);
      offsets[node * 2] = travel!.from[k * 2]! * left;
      offsets[node * 2 + 1] = travel!.from[k * 2 + 1]! * left;
    });
    renderer?.offsetsChanged(travel.ids, offsets);
    fade = Math.min(1, Math.max(0, passed - 1));
    dirty = true;
    if (passed >= travel.until) endTravel();
  }

  /** Puts travelling points where they belong. */
  function endTravel(): void {
    if (!travel) return;
    for (const node of travel.ids) offsets[node * 2] = offsets[node * 2 + 1] = 0;
    renderer?.offsetsChanged(travel.ids, offsets);
    travel = null;
    fade = 1;
  }

  function frame(time: number): void {
    handle = 0;
    if (!running()) return;
    const elapsed = last ? Math.max(0, time - last) : 0;
    const dt = Math.min(0.05, elapsed / 1000);
    last = time;
    const moving = mode === "full" && scene.count > 0;
    if (moving) phase += dt;
    stepTravel(time);
    // Light has no springs: the held point follows the hand directly.
    if (active.size && mode === "full") {
      stepSprings(active, offsets, pull, dt || 0.016);
      const touched = [...active.keys()];
      if (!pull) settle(active, offsets);
      renderer?.offsetsChanged(touched, offsets);
      dirty = true;
    }
    if (moving && sample && elapsed) measure(time, elapsed);
    const idle = time - lastInput > IDLE_AFTER_MS && !active.size && !pull;
    if (!dirty && !(moving && !(idle && time - lastDraw < IDLE_FRAME_MS))) {
      if (moving) request();
      return;
    }
    lastDraw = time;
    dirty = false;
    draw();
    if (moving || active.size) request();
  }

  /** The first two seconds decide: a median frame over 33 ms means Light. */
  function measure(time: number, elapsed: number): void {
    if (!sampleStart) sampleStart = time;
    sample!.push(elapsed);
    if (time - sampleStart < SLOW_SAMPLE_MS) return;
    const sorted = sample!.sort((a, b) => a - b);
    const median = sorted[sorted.length >> 1]!;
    sample = null;
    if (median > SLOW_FRAME_MS && !chosen) apply("light", "slow");
  }

  function apply(next: LivingMode, why: LightReason): void {
    if (destroyed) return;
    pull = null;
    travel = null;
    fade = 1;
    active.clear();
    offsets.fill(0);
    renderer?.destroy();
    renderer = null;
    // A canvas keeps its first context type, so each change needs a new one.
    const canvas = doc.createElement("canvas");
    canvas.className = points.className;
    points.replaceWith(canvas);
    points = canvas;
    mode = next;
    reason = why;
    if (next === "full") {
      // A lost context is not "cannot draw": Moving can be chosen again.
      renderer = createFull(points, scene, colors, () => apply("light", "lost"));
      if (!renderer) {
        webgl = false;
        apply("light", "noWebgl");
        return;
      }
    } else {
      renderer = createLight(points, scene, colors, () => {});
    }
    // The pixel ratio follows the mode, however the mode was chosen.
    resize();
    last = 0;
    options.onMode(mode, reason);
    invalidate();
  }

  function resize(): void {
    dpr = Math.min(win.devicePixelRatio || 1, mode === "light" ? 1 : 2);
    const box = host.getBoundingClientRect();
    if (box.width < 2 || box.height < 2) {
      renderer?.resize(width, height, dpr);
      return;
    }
    const changed = box.width !== width || box.height !== height;
    width = box.width;
    height = box.height;
    renderer?.resize(width, height, dpr);
    overlay.width = Math.max(1, Math.round(width * dpr));
    overlay.height = Math.max(1, Math.round(height * dpr));
    if (!moved) fit();
    invalidate();
    if (changed) options.onResize?.();
  }

  function fit(): void {
    const reach = Math.max(40, scene.reach) * 1.04;
    camera.x = 0;
    camera.y = scene.reach * 0.02;
    camera.z = clampZoom(Math.min(width / (2 * reach), Math.max(1, height - 48) / (2 * reach * TILT)));
    moved = false;
    invalidate();
  }

  const clampZoom = (z: number): number => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
  const toWorld = (x: number, y: number): [number, number] =>
    [(x - width / 2) / camera.z + camera.x, (y - height / 2) / camera.z + camera.y];

  function screenOf(node: number): [number, number] {
    const at = nodePosition(scene, node, phase, [0, 0]);
    return [
      (at[0] + offsets[node * 2]! - camera.x) * camera.z + width / 2,
      (at[1] + offsets[node * 2 + 1]! - camera.y) * camera.z + height / 2,
    ];
  }

  function pick(x: number, y: number): number {
    const [wx, wy] = toWorld(x, y);
    const at: [number, number] = [0, 0];
    let best = -1;
    let bestSquare = (HIT_PIXELS / camera.z) ** 2;
    for (let i = 0; i < scene.count; i += 1) {
      nodePosition(scene, i, phase, at);
      const dx = at[0] + offsets[i * 2]! - wx;
      const dy = at[1] + offsets[i * 2 + 1]! - wy;
      const square = dx * dx + dy * dy;
      if (square < bestSquare) {
        bestSquare = square;
        best = i;
      }
    }
    return best;
  }

  function zoomAt(factor: number, x: number, y: number): void {
    const before = toWorld(x, y);
    camera.z = clampZoom(camera.z * factor);
    const after = toWorld(x, y);
    camera.x += before[0] - after[0];
    camera.y += before[1] - after[1];
    moved = true;
    invalidate();
  }

  const pointers = new Map<number, [number, number]>();
  let travelled = 0;
  let pinch = 0;
  let pressed = -1;

  const local = (event: { clientX: number; clientY: number }): [number, number] => {
    const box = host.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top];
  };

  function touched(): void {
    lastInput = now();
  }

  function hovered(node: number, x: number, y: number): void {
    hover = node;
    host.dataset.over = node >= 0 ? "point" : "";
    options.onHover(node, x, y);
  }

  function release(): void {
    if (!pull) return;
    pull = null;
    if (mode === "light") {
      // No motion in Light: the points are simply back.
      const ids = [...active.keys()];
      active.clear();
      offsets.fill(0);
      renderer?.offsetsChanged(ids, offsets);
    }
    invalidate();
  }

  const onDown = (event: PointerEvent): void => {
    if (event.button > 0) return;
    touched();
    host.setPointerCapture?.(event.pointerId);
    const at = local(event);
    pointers.set(event.pointerId, at);
    travelled = 0;
    hovered(-1, 0, 0);
    if (pointers.size === 1) {
      pressed = pick(at[0], at[1]);
    } else {
      release();
      pressed = -1;
      pinch = 0;
    }
  };

  const onMove = (event: PointerEvent): void => {
    touched();
    const at = local(event);
    const before = pointers.get(event.pointerId);
    if (!before) {
      const node = pick(at[0], at[1]);
      if (node !== hover || node >= 0) hovered(node, at[0], at[1]);
      return;
    }
    const dx = at[0] - before[0];
    const dy = at[1] - before[1];
    travelled += Math.abs(dx) + Math.abs(dy);
    pointers.set(event.pointerId, at);
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()] as [[number, number], [number, number]];
      const apart = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (pinch) zoomAt(apart / pinch, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      pinch = apart;
      return;
    }
    if (pressed >= 0) {
      // A press on a point becomes a pull only once it is clearly not a click.
      if (!pull && travelled >= CLICK_SLACK) {
        endTravel();
        pull = grab(scene, pressed, phase);
        pullOrigin = toWorld(at[0] - dx, at[1] - dy);
        for (const node of pull.shares.keys()) if (!active.has(node)) active.set(node, [0, 0]);
      }
      if (pull) {
        const world = toWorld(at[0], at[1]);
        pull.dx = world[0] - pullOrigin[0];
        pull.dy = world[1] - pullOrigin[1];
        if (mode === "light") {
          for (const [node, share] of pull.shares) {
            offsets[node * 2] = pull.dx * share;
            offsets[node * 2 + 1] = pull.dy * share;
          }
          renderer?.offsetsChanged(pull.shares.keys(), offsets);
          dirty = true;
        }
      }
    } else {
      camera.x -= dx / camera.z;
      camera.y -= dy / camera.z;
      if (travelled >= CLICK_SLACK) moved = true;
      dirty = true;
    }
    request();
  };

  const onUp = (event: PointerEvent): void => {
    if (!pointers.delete(event.pointerId)) return;
    touched();
    const node = pressed;
    pressed = -1;
    release();
    if (travelled < CLICK_SLACK && event.type === "pointerup" && !pointers.size) {
      select(node);
      options.onSelect(node);
    }
  };

  const onLeave = (): void => hovered(-1, 0, 0);
  const onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    touched();
    const [x, y] = local(event);
    zoomAt(Math.exp(-event.deltaY * 0.0014), x, y);
  };
  const onVisibility = (): void => {
    if (hidden()) stop();
    else invalidate();
  };

  function select(node: number): void {
    selected = node >= 0 && node < scene.count ? node : -1;
    invalidate();
  }

  host.addEventListener("pointerdown", onDown);
  host.addEventListener("pointermove", onMove);
  host.addEventListener("pointerup", onUp);
  host.addEventListener("pointercancel", onUp);
  host.addEventListener("pointerleave", onLeave);
  host.addEventListener("wheel", onWheel, { passive: false });
  doc.addEventListener("visibilitychange", onVisibility);
  const observer = win.ResizeObserver ? new win.ResizeObserver(() => resize()) : null;
  observer?.observe(host);
  win.addEventListener("resize", resize);

  if (options.reducedMotion) apply("light", "reducedMotion");
  else apply("full", null);

  return {
    mode: () => mode,
    lightReason: () => reason,
    canMove: () => webgl,
    setMode(next) {
      if (next === mode || (next === "full" && !webgl)) return;
      chosen = true;
      sample = null;
      apply(next, null);
    },
    fit,
    select,
    selected: () => selected,
    update(next, previous) {
      if (destroyed) return;
      release();
      const was: (readonly [number, number] | null)[] = Array.from(previous, (old) => {
        if (old < 0 || old >= scene.count) return null;
        const at = nodePosition(scene, old, phase, [0, 0]);
        return [at[0] + offsets[old * 2]!, at[1] + offsets[old * 2 + 1]!] as const;
      });
      const seen = new Set<string>();
      for (let k = 0; k < scene.links.length; k += 3) {
        seen.add(`${scene.links[k]},${scene.links[k + 1]},${scene.links[k + 2]}`);
      }
      let fresh = false;
      for (let k = 0; k < next.links.length / 3; k += 1) {
        const from = previous[next.links[k * 3]!]!;
        const to = previous[next.links[k * 3 + 1]!]!;
        next.fresh[k] = seen.has(`${from},${to},${next.links[k * 3 + 2]}`) ? 0 : 1;
        fresh ||= next.fresh[k] === 1;
      }
      scene = next;
      offsets = new Float32Array(next.count * 2);
      selected = -1;
      hover = -1;
      apply(mode, reason);
      if (!moved) fit();
      if (mode !== "full") return;
      const ids: number[] = [];
      const from: number[] = [];
      const delay: number[] = [];
      // Chats pulled into a topic start one after another.
      const order = new Map<number, number>();
      for (const topic of next.topics) topic.members.forEach((node, j) => order.set(node, j));
      was.forEach((at, node) => {
        if (!at) return;
        const now = nodePosition(next, node, phase, [0, 0]);
        if (Math.hypot(at[0] - now[0], at[1] - now[1]) < 0.5) return;
        ids.push(node);
        from.push(at[0] - now[0], at[1] - now[1]);
        delay.push(Math.min(TRAVEL_STAGGER_MAX, (order.get(node) ?? 0) * TRAVEL_STAGGER));
      });
      if (!ids.length && !fresh) return;
      const until = Math.max(2, TRAVEL_SECONDS + delay.reduce((a, b) => Math.max(a, b), 0));
      travel = { start: now(), ids, from, delay, until };
      fade = 0;
      stepTravel(travel.start);
      request();
    },
    setFilter(shown) {
      if (destroyed) return;
      const changed: number[] = [];
      for (let i = 0; i < scene.count; i += 1) {
        const at = i * NODE_STRIDE + 7;
        const kind = (scene.nodes[at]! % FILTERED_OUT) + (!shown || shown(i) ? 0 : FILTERED_OUT);
        if (kind !== scene.nodes[at]) {
          scene.nodes[at] = kind;
          changed.push(i);
        }
      }
      if (changed.length) {
        renderer?.filterChanged(changed, scene);
        invalidate();
      }
    },
    setCover(right, bottom) {
      if (cover.right === right && cover.bottom === bottom) return;
      cover.right = right;
      cover.bottom = bottom;
      invalidate();
    },
    focusTopic(t, right = 0, bottom = 0) {
      const topic = scene.topics[t];
      if (!topic) return;
      const usable = Math.max(120, width - right);
      const tall = Math.max(120, height - bottom);
      // Room for the title under the topic.
      const reach = topic.extent + 6;
      camera.z = clampZoom(Math.min(FOCUS_ZOOM_MAX, (usable - 48) / (2 * reach), (tall - 88) / (2 * reach * TILT)));
      const at = nodePosition(scene, topic.node, phase, [0, 0]);
      camera.x = at[0] + (width - usable) / 2 / camera.z;
      camera.y = at[1] + (height - tall) / 2 / camera.z;
      moved = true;
      invalidate();
    },
    reveal(node, rightInset = 0, bottomInset = 0) {
      if (node < 0 || node >= scene.count) return;
      const [x, y] = screenOf(node);
      const usable = Math.max(1, width - rightInset);
      const tall = Math.max(1, height - bottomInset);
      if (x >= 24 && x <= usable - 24 && y >= 24 && y <= tall - 24) return;
      camera.x += (x - usable / 2) / camera.z;
      camera.y += (y - tall / 2) / camera.z;
      invalidate();
    },
    camera: () => ({ ...camera }),
    setCamera(next) {
      camera.x = next.x;
      camera.y = next.y;
      camera.z = clampZoom(next.z);
      moved = true;
      invalidate();
    },
    screenOf,
    redraw: invalidate,
    zoomBy(factor) {
      touched();
      zoomAt(factor, width / 2, height / 2);
    },
    panBy(dx, dy) {
      touched();
      camera.x += dx / camera.z;
      camera.y += dy / camera.z;
      moved = true;
      invalidate();
    },
    pause() {
      paused = true;
      release();
      pointers.clear();
      stop();
    },
    resume() {
      paused = false;
      touched();
      resize();
      invalidate();
    },
    setPhase(seconds) {
      phase = seconds;
      invalidate();
    },
    stats: () => ({ draws, running: handle !== 0 }),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      stop();
      observer?.disconnect();
      win.removeEventListener("resize", resize);
      doc.removeEventListener("visibilitychange", onVisibility);
      host.removeEventListener("pointerdown", onDown);
      host.removeEventListener("pointermove", onMove);
      host.removeEventListener("pointerup", onUp);
      host.removeEventListener("pointercancel", onUp);
      host.removeEventListener("pointerleave", onLeave);
      host.removeEventListener("wheel", onWheel);
      renderer?.destroy();
      renderer = null;
      active.clear();
      pull = null;
      travel = null;
      scene.nodes.fill(0, 0, scene.count * NODE_STRIDE);
      scene.links.fill(0);
      for (const topic of scene.topics) (topic.members as number[]).length = 0;
      offsets.fill(0);
      offsets = new Float32Array(0);
      labels?.clearRect(0, 0, overlay.width, overlay.height);
      for (const canvas of [points, overlay]) {
        canvas.width = 0;
        canvas.height = 0;
        canvas.remove();
      }
    },
  };
}
