import type { Ui2I18nController } from "../../i18n/index.js";
import { createUi2Button } from "../../ui-kit/index.js";
import { relLabel } from "../labels.js";
import {
  camerasClose,
  computeZoomLimits,
  DEFAULT_FIT_PADDING,
  fitBounds,
  lerpCamera,
  panByScreen,
  visibleWorldBounds,
  worldToScreen,
  zoomAtPoint,
  type CameraState,
  type Viewport,
  type ZoomLimits,
} from "./camera.js";
import { computeFocusArrangement, type FocusArrangement } from "./focus-layout.js";
import { boxesIntersect, placeLabels, type ScreenBox } from "./label-placement.js";
import { noteTitle, planFocusTitles, planTitles, quietDots, type Measure, type PlannedTitle } from "./title-plan.js";
import {
  dotScreenRadius,
  type Bounds,
  type LayoutEdge,
  type LayoutNode,
  type MapLayout,
} from "./layout.js";
import {
  createPickIndex,
  pickNodeAtScreen,
  pickTopicAtScreen,
  type PickIndex,
  type TopicHitTarget,
} from "./pick.js";
import { findSubTopics, zoomForNotes, type SubTopic } from "./titles.js";
import type { VisibilityState } from "./visibility.js";

export interface CanvasMapViewDeps {
  doc: Document;
  i18n: Ui2I18nController;
  onSelectNode(node: LayoutNode, opener: HTMLElement): void;
  onSelectTopic(slug: string): void;
  onEscape?(): void;
  /** Test seam for jsdom where HTMLCanvasElement.getContext returns null. */
  getContext?: (canvas: HTMLCanvasElement) => CanvasRenderingContext2D | null;
}

export interface CanvasMapStats {
  drawCount: number;
  lastDrawMs: number;
  lastEdgeCount: number;
  lastLabelCount: number;
  lastNodeCount: number;
  lastTopicTitleCount: number;
  lastSubTitleCount: number;
  isRestingComplete: boolean;
}

export interface CanvasMapView {
  readonly element: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  setLayout(layout: MapLayout, options?: { preserveCamera?: boolean }): void;
  setVisibility(visibility: VisibilityState): void;
  fitAll(instant?: boolean): void;
  focusOnTopic(slug: string, instant?: boolean): void;
  focusOnNode(key: string, instant?: boolean): void;
  ensureNodeInView(key: string): void;
  focusOnVisible(instant?: boolean): void;
  zoomBy(factor: number): void;
  panBy(dx: number, dy: number): void;
  getCamera(): CameraState;
  setCamera(camera: CameraState): void;
  refreshTheme(): void;
  refreshLabels(): void;
  getStats(): CanvasMapStats;
  destroy(): void;
}

/** Decision 13: cap drawn links while moving or hovering on very large maps. */
export const MAX_MOVING_EDGES = 2_000;
const REST_EDGE_SLICE = 1_500;
const REST_SETTLE_MS = 140;
const DRAG_THRESHOLD_PX = 4;
const ANIM_DURATION_MS = 220;
const HOVER_FADE_MS = 120;
/** The pointer must rest on a note this long before it counts as hovered. */
const HOVER_REST_MS = 80;
const MORPH_MS = 260;
/** In Focus, relation names show on every link only up to this many links. */
const FOCUS_NAMED_LINKS = 8;
const INTRO_FADE_MS = 300;
const FIT_PADDING = DEFAULT_FIT_PADDING;
/** Arrows and relation names appear once the topic is this large on screen. */
const SHOW_ARROWS_AT = 0.3;
const KEY_PAN_PX = 84;
const KEY_ZOOM_STEP = 1.25;
const FALLBACK_WIDTH = 960;
const FALLBACK_HEIGHT = 600;
const GLOW_SPRITE_SIZE = 128;

interface ThemePalette {
  bg: string;
  surface: string;
  fg: string;
  fg2: string;
  fg3: string;
  line: string;
  lineStrong: string;
  accent: string;
  font: string;
  isDark: boolean;
}

let mapHintSeq = 0;

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

export function createCanvasMapView(deps: CanvasMapViewDeps): CanvasMapView {
  const { doc, i18n } = deps;
  const win = doc.defaultView;

  const wrap = doc.createElement("div");
  wrap.className = "ui2-constellation-map";
  wrap.dataset.ui2ConstellationMap = "canvas";

  const hintId = `ui2-constellation-map-hint-${++mapHintSeq}`;
  const hint = doc.createElement("span");
  hint.id = hintId;
  hint.className = "ui2-visually-hidden";
  hint.textContent = i18n.t("constellation.map.hint");

  const canvas = doc.createElement("canvas");
  canvas.className = "ui2-constellation-canvas";
  canvas.tabIndex = 0;
  canvas.setAttribute("role", "region");
  canvas.setAttribute("aria-label", i18n.t("constellation.map.label"));
  canvas.setAttribute("aria-describedby", hintId);

  const legend = doc.createElement("p");
  legend.className = "ui2-constellation-map-legend";
  legend.id = `${hintId}-legend`;
  legend.textContent = i18n.t("constellation.legend");
  legend.hidden = true;

  const controls = doc.createElement("div");
  controls.className = "ui2-constellation-map-controls";
  const zoomInBtn = createUi2Button(doc, {
    label: "+",
    ariaLabel: i18n.t("constellation.controls.zoomIn"),
    size: "sm",
    variant: "ghost",
    onClick: () => zoomBy(KEY_ZOOM_STEP),
  });
  zoomInBtn.classList.add("ui2-constellation-zoom-btn");
  zoomInBtn.dataset.ui2MapControl = "zoom-in";
  const zoomOutBtn = createUi2Button(doc, {
    label: "−",
    ariaLabel: i18n.t("constellation.controls.zoomOut"),
    size: "sm",
    variant: "ghost",
    onClick: () => zoomBy(1 / KEY_ZOOM_STEP),
  });
  zoomOutBtn.classList.add("ui2-constellation-zoom-btn");
  zoomOutBtn.dataset.ui2MapControl = "zoom-out";
  const fitBtn = createUi2Button(doc, {
    label: i18n.t("constellation.controls.fitAll"),
    size: "sm",
    variant: "ghost",
    onClick: () => fitAll(),
  });
  fitBtn.classList.add("ui2-constellation-fit-btn");
  fitBtn.dataset.ui2MapControl = "fit-all";
  const aboutBtn = createUi2Button(doc, {
    label: "i",
    ariaLabel: i18n.t("constellation.controls.about"),
    size: "sm",
    variant: "ghost",
    onClick: () => setLegendOpen(legend.hidden !== false),
  });
  aboutBtn.classList.add("ui2-constellation-zoom-btn");
  aboutBtn.dataset.ui2MapControl = "about";
  aboutBtn.setAttribute("aria-controls", legend.id);
  aboutBtn.setAttribute("aria-expanded", "false");
  function setLegendOpen(open: boolean): void {
    legend.hidden = !open;
    aboutBtn.setAttribute("aria-expanded", String(open));
  }
  controls.append(zoomInBtn, zoomOutBtn, fitBtn, aboutBtn);
  wrap.append(hint, canvas, legend, controls);

  let destroyed = false;
  let layout: MapLayout | null = null;
  let pickIndex: PickIndex | null = null;
  let visibility: VisibilityState | null = null;
  let viewport: Viewport = { width: FALLBACK_WIDTH, height: FALLBACK_HEIGHT };
  let backingSize: { width: number; height: number } | null = null;
  let dpr = 1;
  let limits: ZoomLimits = { minZoom: 0.05, maxZoom: 4 };
  let fitZoom = 1;
  /** Baseline fit zoom preserved across aside open/close so ambient labels do not ghost in. */
  let ambientBaseZoom = 1;
  let hasFittedOnce = false;
  let camera: CameraState = { x: 0, y: 0, zoom: 1 };
  let topicHitTargets: TopicHitTarget[] = [];
  let groupHitTargets: TopicHitTarget[] = [];
  let groups: SubTopic[] = [];
  /** `layout` with the positions on screen now (they differ in Focus). */
  let shown: MapLayout | null = null;
  let arrangement: FocusArrangement | null = null;
  let morph: { from: Float64Array; to: Float64Array; startMs: number } | null = null;
  let hoverTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingHover: string | null = null;
  let haloSprite: HTMLCanvasElement | null = null;
  let hoveredKey: string | null = null;
  /** The note whose highlight is drawn (kept while it fades out). */
  let overlayKey: string | null = null;
  let hoverLabels: { id: string; titles: PlannedTitle[] } | null = null;
  // The resting picture is kept, so that hovering only draws the highlight on top of it.
  let baseValid = false;
  let canvasIsBase = false;
  let baseCache: HTMLCanvasElement | null = null;
  let baseCached = false;
  let palette: ThemePalette = readPalette();
  const textWidthCache = new Map<string, number>();

  // Cached star light sprite (dark mode only, built from the --fg token).
  let glowSprite: HTMLCanvasElement | null = null;

  // Dirty-driven render scheduling (never an idle loop).
  let rafId: number | null = null;
  let restTimer: ReturnType<typeof setTimeout> | null = null;
  let moving = false;
  let anim: { from: CameraState; to: CameraState; startMs: number; durationMs: number } | null = null;

  // Smooth hover fade (~120 ms) and one-time first-open map fade-in (~300 ms).
  let hoverFadeMix = 0;
  let hoverFadeAnim: { from: number; to: number; startMs: number; durationMs: number } | null = null;
  let hasPlayedIntro = false;
  let introAlpha = 1;
  let introAnim: { startMs: number; durationMs: number } | null = null;

  // Progressive resting edge layer for > 2,000 edges (Decision 13).
  let edgeLayerCanvas: HTMLCanvasElement | null = null;
  let edgeLayerCtx: CanvasRenderingContext2D | null = null;
  let edgeLayerCursor = 0;
  let edgeLayerDone = true;

  let drawCount = 0;
  let lastDrawMs = 0;
  let lastEdgeCount = 0;
  let lastLabelCount = 0;
  let lastNodeCount = 0;
  let lastTopicTitleCount = 0;
  let lastSubTitleCount = 0;

  const activePointers = new Map<number, { x: number; y: number }>();
  let dragStart: { id: number; startX: number; startY: number; lastX: number; lastY: number; maxDist: number } | null = null;
  let pinchState: { dist: number; midX: number; midY: number } | null = null;

  function getCtx(target: HTMLCanvasElement = canvas): CanvasRenderingContext2D | null {
    if (deps.getContext) return deps.getContext(target);
    try {
      return target.getContext("2d");
    } catch {
      return null;
    }
  }

  function readPalette(): ThemePalette {
    const target = wrap.isConnected ? wrap : doc.documentElement;
    const cs = win?.getComputedStyle?.(target);
    const rootCs = target !== doc.documentElement ? win?.getComputedStyle?.(doc.documentElement) : cs;
    const read = (token: string): string =>
      cs?.getPropertyValue(token)?.trim() || rootCs?.getPropertyValue(token)?.trim() || "";
    const themeAttr = doc.documentElement.getAttribute("data-theme");
    const isDark =
      themeAttr === "dark" ||
      (themeAttr !== "light" && (win?.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? false));
    return {
      bg: read("--bg"),
      surface: read("--surface"),
      fg: read("--fg"),
      fg2: read("--fg-2"),
      fg3: read("--fg-3"),
      line: read("--line"),
      lineStrong: read("--line-strong"),
      accent: read("--accent"),
      font: read("--font") || "sans-serif",
      isDark,
    };
  }

  /**
   * A soft round sprite filled with one token colour, built from stacked faint disks
   * (no colour literals). `alphaAt(t)` is the wanted opacity at distance t (0..1).
   */
  function softSprite(colour: string, alphaAt: (t: number) => number): HTMLCanvasElement | null {
    if (!colour || deps.getContext) return null;
    const sprite = doc.createElement("canvas");
    sprite.width = GLOW_SPRITE_SIZE;
    sprite.height = GLOW_SPRITE_SIZE;
    const sctx = getCtx(sprite);
    if (!sctx) return null;
    const half = GLOW_SPRITE_SIZE / 2;
    sctx.fillStyle = colour;
    const steps = 40;
    let have = 0;
    for (let i = steps - 1; i >= 0; i -= 1) {
      const t = i / steps;
      const want = Math.min(0.98, alphaAt(t));
      const add = (want - have) / Math.max(0.02, 1 - have);
      if (add <= 0) continue;
      sctx.globalAlpha = Math.min(1, add);
      sctx.beginPath();
      sctx.arc(half, half, half * ((i + 1) / steps), 0, Math.PI * 2);
      sctx.fill();
      have = want;
    }
    return sprite;
  }

  /** Star light: a bright core and wide halo in dark mode, a faint soft halo in light mode. */
  function ensureGlowSprite(): HTMLCanvasElement | null {
    glowSprite ??= softSprite(
      palette.fg,
      palette.isDark
        ? (t) => 0.72 * Math.pow(Math.max(0, 1 - t / 0.42), 2) + 0.3 * Math.pow(1 - t, 2.2)
        : (t) => 0.24 * Math.pow(1 - t, 1.3),
    );
    return glowSprite;
  }

  /** A blurred patch of background colour that lets stars fade away behind a title. */
  function ensureHaloSprite(): HTMLCanvasElement | null {
    haloSprite ??= softSprite(palette.bg, (t) => (t < 0.45 ? 0.76 : 0.76 * Math.pow((1 - t) / 0.55, 1.6)));
    return haloSprite;
  }

  function clearHover(): void {
    if (hoverTimer !== null) clearTimeout(hoverTimer);
    hoverTimer = null;
    pendingHover = null;
    hoveredKey = null;
    overlayKey = null;
    hoverFadeAnim = null;
    hoverFadeMix = 0;
  }

  function setHover(key: string | null): void {
    if (key === hoveredKey) return;
    hoveredKey = key;
    if (key !== null) overlayKey = key;
    startHoverFade(key !== null ? 1 : 0);
    scheduleFrame();
  }

  /** Move the drawn notes toward the Focus rings, or back to their places. */
  function arrange(): void {
    if (!layout || !shown || !visibility) return;
    arrangement = computeFocusArrangement(layout, visibility, viewport);
    const n = shown.nodes.length;
    const from = new Float64Array(n * 2);
    const to = new Float64Array(n * 2);
    let changed = false;
    for (let i = 0; i < n; i += 1) {
      const target = arrangement?.positions.get(i) ?? layout.nodes[i];
      from[i * 2] = shown.nodes[i].x;
      from[i * 2 + 1] = shown.nodes[i].y;
      to[i * 2] = target.x;
      to[i * 2 + 1] = target.y;
      if (Math.abs(from[i * 2] - target.x) + Math.abs(from[i * 2 + 1] - target.y) > 0.01) changed = true;
    }
    if (!changed) return;
    morph = { from, to, startMs: nowMs() };
    if (reducedMotion() || deps.getContext) stepMorph(morph.startMs + MORPH_MS);
  }

  /** Advance the move; returns true while it is still running. */
  function stepMorph(now: number): boolean {
    if (!morph || !shown) return false;
    const t = Math.max(0, Math.min(1, (now - morph.startMs) / MORPH_MS));
    const eased = 1 - Math.pow(1 - t, 3);
    for (let i = 0; i < shown.nodes.length; i += 1) {
      const node = shown.nodes[i];
      node.x = morph.from[i * 2] + (morph.to[i * 2] - morph.from[i * 2]) * eased;
      node.y = morph.from[i * 2 + 1] + (morph.to[i * 2 + 1] - morph.from[i * 2 + 1]) * eased;
    }
    invalidateEdgeLayer();
    if (t < 1) return true;
    morph = null;
    pickIndex = createPickIndex(shown);
    return false;
  }

  function reducedMotion(): boolean {
    if (doc.documentElement.getAttribute("data-reduced-motion") === "true") return true;
    return win?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
  }

  function scheduleFrame(): void {
    if (destroyed || rafId !== null) return;
    if (win && typeof win.requestAnimationFrame === "function") {
      rafId = win.requestAnimationFrame(() => {
        rafId = null;
        if (!destroyed) tickFrame();
      });
    } else {
      rafId = setTimeout(() => {
        rafId = null;
        if (!destroyed) tickFrame();
      }, 0) as unknown as number;
    }
  }

  function cancelFrame(): void {
    if (rafId === null) return;
    if (win && typeof win.cancelAnimationFrame === "function") {
      win.cancelAnimationFrame(rafId);
    } else {
      clearTimeout(rafId);
    }
    rafId = null;
  }

  function invalidateEdgeLayer(): void {
    baseValid = false;
    baseCached = false;
    canvasIsBase = false;
    hoverLabels = null;
    edgeLayerCursor = 0;
    edgeLayerDone = !layout || layout.edges.length <= MAX_MOVING_EDGES;
    if (edgeLayerCtx && edgeLayerCanvas) {
      edgeLayerCtx.setTransform(1, 0, 0, 1, 0, 0);
      edgeLayerCtx.clearRect(0, 0, edgeLayerCanvas.width, edgeLayerCanvas.height);
    }
  }

  function markMoving(): void {
    moving = true;
    clearHover();
    invalidateEdgeLayer();
    if (restTimer !== null) clearTimeout(restTimer);
    restTimer = setTimeout(() => {
      restTimer = null;
      if (destroyed) return;
      moving = false;
      invalidateEdgeLayer();
      scheduleFrame();
    }, REST_SETTLE_MS);
  }

  function startHoverFade(target: number): void {
    if (reducedMotion()) {
      hoverFadeAnim = null;
      hoverFadeMix = target;
      return;
    }
    if (Math.abs(hoverFadeMix - target) < 0.005 && !hoverFadeAnim) return;
    hoverFadeAnim = {
      from: hoverFadeMix,
      to: target,
      startMs: nowMs(),
      durationMs: HOVER_FADE_MS,
    };
    scheduleFrame();
  }

  function syncCanvasSize(preserveLeftEdgeOnWidthChange = false): boolean {
    const rect = wrap.getBoundingClientRect?.();
    const prevWidth = viewport.width;
    const width = Math.max(1, rect && rect.width > 0 ? rect.width : viewport.width || FALLBACK_WIDTH);
    const height = Math.max(1, rect && rect.height > 0 ? rect.height : viewport.height || FALLBACK_HEIGHT);
    const nextDpr = Math.max(1, Math.min(4, win?.devicePixelRatio ?? 1));
    const backingW = Math.max(1, backingSize ? backingSize.width : Math.round(width * nextDpr));
    const backingH = Math.max(1, backingSize ? backingSize.height : Math.round(height * nextDpr));

    const changed =
      Math.abs(width - viewport.width) > 0.25 ||
      Math.abs(height - viewport.height) > 0.25 ||
      Math.abs(nextDpr - dpr) > 0.001 ||
      canvas.width !== backingW ||
      canvas.height !== backingH;

    // Keep the map visually pinned (no jump) when the right-hand aside opens or closes.
    if (
      preserveLeftEdgeOnWidthChange &&
      hasFittedOnce &&
      layout &&
      Math.abs(width - prevWidth) > 1 &&
      camera.zoom > 0
    ) {
      const dxWorld = (width - prevWidth) / (2 * camera.zoom);
      camera = { ...camera, x: camera.x + dxWorld };
      if (anim) {
        anim = {
          ...anim,
          from: { ...anim.from, x: anim.from.x + dxWorld },
          to: { ...anim.to, x: anim.to.x + dxWorld },
        };
      }
    }

    viewport = { width, height };
    dpr = nextDpr;
    if (canvas.width !== backingW || canvas.height !== backingH) {
      canvas.width = backingW;
      canvas.height = backingH;
    }
    if (changed && layout) {
      limits = computeZoomLimits(layout.bounds, viewport);
      fitZoom = fitBounds(layout.bounds, viewport, limits, FIT_PADDING).zoom;
      if (!preserveLeftEdgeOnWidthChange) {
        ambientBaseZoom = fitZoom;
      } else {
        // Keep ambient threshold stable when an aside narrows the viewport without zooming.
        ambientBaseZoom = Math.max(ambientBaseZoom, fitZoom);
      }
      invalidateEdgeLayer();
    }
    return changed;
  }

  function moveCameraTo(target: CameraState, instant = false): void {
    if (instant || reducedMotion() || camerasClose(camera, target)) {
      anim = null;
      camera = { ...target };
      moving = false;
      invalidateEdgeLayer();
      scheduleFrame();
      return;
    }
    anim = {
      from: { ...camera },
      to: { ...target },
      startMs: nowMs(),
      durationMs: ANIM_DURATION_MS,
    };
    markMoving();
    scheduleFrame();
  }

  function ensureEdgeLayer(): CanvasRenderingContext2D | null {
    if (deps.getContext) return null;
    if (!edgeLayerCanvas) {
      edgeLayerCanvas = doc.createElement("canvas");
      edgeLayerCtx = getCtx(edgeLayerCanvas);
    }
    if (!edgeLayerCanvas || !edgeLayerCtx) return null;
    if (edgeLayerCanvas.width !== canvas.width || edgeLayerCanvas.height !== canvas.height) {
      edgeLayerCanvas.width = canvas.width;
      edgeLayerCanvas.height = canvas.height;
      edgeLayerCursor = 0;
    }
    return edgeLayerCtx;
  }

  function drawSingleBaseEdge(
    ctx: CanvasRenderingContext2D,
    edge: LayoutEdge,
    nodes: readonly LayoutNode[],
    vis: VisibilityState,
    worldBox: Bounds,
  ): boolean {
    if (vis.mapHidden[edge.fromIndex] || vis.mapHidden[edge.toIndex]) return false;
    const a = nodes[edge.fromIndex];
    const b = nodes[edge.toIndex];
    const eMinX = a.x < b.x ? a.x : b.x;
    const eMaxX = a.x > b.x ? a.x : b.x;
    const eMinY = a.y < b.y ? a.y : b.y;
    const eMaxY = a.y > b.y ? a.y : b.y;
    if (eMaxX < worldBox.minX || eMinX > worldBox.maxX || eMaxY < worldBox.minY || eMinY > worldBox.maxY) {
      return false;
    }
    const pa = worldToScreen(camera, viewport, a.x, a.y);
    const pb = worldToScreen(camera, viewport, b.x, b.y);
    const dx = pb.x - pa.x;
    const dy = pb.y - pa.y;
    const dist = Math.hypot(dx, dy);
    const ra = dotScreenRadius(a.r, camera.zoom) + 0.5;
    const rb = dotScreenRadius(b.r, camera.zoom) + 0.5;
    if (dist <= ra + rb + 0.5) return false;
    const ux = dx / dist;
    const uy = dy / dist;

    const dimmed = vis.mapDimmed[edge.fromIndex] === 1 || vis.mapDimmed[edge.toIndex] === 1;
    const baseAlpha = palette.isDark ? 0.26 : 0.24;
    ctx.globalAlpha = dimmed ? 0.05 : softSelection() ? baseAlpha * 0.55 : baseAlpha;
    ctx.setLineDash(edge.rel === "supersedes" ? [4, 4] : []);
    // Straight thin line ending cleanly at each dot's edge (never on top of dots).
    ctx.beginPath();
    ctx.moveTo(pa.x + ux * ra, pa.y + uy * ra);
    ctx.lineTo(pb.x - ux * rb, pb.y - uy * rb);
    ctx.stroke();
    return true;
  }

  function drawActiveEdge(
    ctx: CanvasRenderingContext2D,
    edge: LayoutEdge,
    nodes: readonly LayoutNode[],
    reservedBoxes: readonly ScreenBox[],
    activeDotBoxes: readonly ScreenBox[],
    style: { close: boolean; named: boolean; around: readonly ScreenBox[]; alpha?: number },
  ): ScreenBox | null {
    const a = nodes[edge.fromIndex];
    const b = nodes[edge.toIndex];
    const pa = worldToScreen(camera, viewport, a.x, a.y);
    const pb = worldToScreen(camera, viewport, b.x, b.y);
    const dx = pb.x - pa.x;
    const dy = pb.y - pa.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1) return null;
    const ux = dx / dist;
    const uy = dy / dist;
    const ra = dotScreenRadius(a.r, camera.zoom);
    const rb = dotScreenRadius(b.r, camera.zoom);
    const clearLen = dist - ra - rb;
    if (clearLen < 2) return null;
    const showArrow = style.close && clearLen >= 16;
    const startPad = ra + 1;
    const endPad = showArrow ? rb + 3 : rb + 1;
    const x1 = pa.x + ux * startPad;
    const y1 = pa.y + uy * startPad;
    const x2 = pb.x - ux * endPad;
    const y2 = pb.y - uy * endPad;

    ctx.save();
    ctx.strokeStyle = palette.accent;
    ctx.fillStyle = palette.accent;
    ctx.lineWidth = style.close ? 1.5 : 1;
    ctx.globalAlpha = (style.close ? 0.9 : 0.6) * (style.alpha ?? 1);
    ctx.setLineDash(edge.rel === "supersedes" ? [5, 4] : []);
    strokeAround(ctx, x1, y1, x2, y2, style.around);
    ctx.setLineDash([]);

    // Proportional arrowhead so dense star hubs stay sleek rather than spiky at far zoom.
    if (showArrow) {
      const arrowLen = Math.min(6, Math.max(3.8, clearLen * 0.22));
      const arrowHalfW = arrowLen * 0.48;
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - ux * arrowLen - uy * arrowHalfW, y2 - uy * arrowLen + ux * arrowHalfW);
      ctx.lineTo(x2 - ux * arrowLen + uy * arrowHalfW, y2 - uy * arrowLen - ux * arrowHalfW);
      ctx.closePath();
      ctx.fill();
    }

    // Relation name along active link only when long enough AND clear of other labels/dots.
    if (style.named && clearLen >= 52) {
      const label = relLabel(i18n.t, edge.rel, true);
      const midX = (x1 + x2) / 2 - uy * 10;
      const midY = (y1 + y2) / 2 + ux * 10;
      ctx.font = `500 12px ${palette.font}`;
      const labelW = measureCached(ctx, label);
      const box: ScreenBox = {
        x1: midX - labelW / 2 - 4,
        y1: midY - 9,
        x2: midX + labelW / 2 + 4,
        y2: midY + 9,
      };
      if (
        !reservedBoxes.some((rb2) => boxesIntersect(box, rb2)) &&
        !activeDotBoxes.some((db) => boxesIntersect(box, db))
      ) {
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.strokeStyle = palette.bg;
        ctx.lineWidth = 3.5;
        ctx.lineJoin = "round";
        ctx.strokeText(label, midX, midY);
        ctx.fillStyle = palette.fg;
        ctx.fillText(label, midX, midY);
        ctx.restore();
        return box;
      }
    }
    ctx.restore();
    return null;
  }

  /** A straight line that leaves a gap wherever a title lies in its way. */
  function strokeAround(
    ctx: CanvasRenderingContext2D,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    boxes: readonly ScreenBox[],
  ): void {
    const dx = x2 - x1;
    const dy = y2 - y1;
    let parts: Array<[number, number]> = [[0, 1]];
    for (const box of boxes) {
      let enter = 0;
      let leave = 1;
      for (const [p, q] of [
        [-dx, x1 - box.x1],
        [dx, box.x2 - x1],
        [-dy, y1 - box.y1],
        [dy, box.y2 - y1],
      ] as const) {
        if (p === 0) {
          if (q < 0) leave = -1;
        } else if (p < 0) {
          enter = Math.max(enter, q / p);
        } else {
          leave = Math.min(leave, q / p);
        }
      }
      if (enter >= leave) continue;
      parts = parts.flatMap(([a, b]): Array<[number, number]> => {
        const out: Array<[number, number]> = [];
        if (a < Math.min(b, enter)) out.push([a, Math.min(b, enter)]);
        if (Math.max(a, leave) < b) out.push([Math.max(a, leave), b]);
        return out;
      });
    }
    ctx.beginPath();
    for (const [a, b] of parts) {
      ctx.moveTo(x1 + dx * a, y1 + dy * a);
      ctx.lineTo(x1 + dx * b, y1 + dy * b);
    }
    ctx.stroke();
  }

  const measureText = (ctx: CanvasRenderingContext2D): Measure => (text, size, weight) => {
    ctx.font = `${weight} ${size}px ${palette.font}`;
    return measureCached(ctx, text);
  };

  /** The zoom controls in the bottom-right corner. */
  function controlsBox(): ScreenBox {
    return { x1: Math.max(0, viewport.width - 204), y1: Math.max(0, viewport.height - 48), x2: viewport.width, y2: viewport.height };
  }

  /** A selected note dims the rest a little, so that its links stand out. */
  function softSelection(): boolean {
    return Boolean(
      visibility &&
        visibility.focusRootIndex < 0 &&
        visibility.activeEdgeNodeIndex >= 0 &&
        visibility.searchMatches.length === 0,
    );
  }

  /**
   * The lines behind a sub-topic title's letters. Drawn before the stars, so that the
   * title never cuts a star into slices.
   */
  function drawTitleBacking(ctx: CanvasRenderingContext2D, title: PlannedTitle, alpha: number): void {
    ctx.save();
    ctx.textAlign = title.align;
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.strokeStyle = palette.bg;
    ctx.font = `${title.weight} ${title.size}px ${palette.font}`;
    for (const [width, strength] of [[9, 0.45], [4, 1]]) {
      ctx.globalAlpha = alpha * strength;
      ctx.lineWidth = width;
      title.lines.forEach((line, i) => ctx.strokeText(line, title.x, title.y + title.lineHeight * i));
    }
    ctx.restore();
  }

  function drawTitle(ctx: CanvasRenderingContext2D, title: PlannedTitle, alpha: number): void {
    const { box } = title;
    ctx.save();
    ctx.textAlign = title.align;
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.strokeStyle = palette.bg;
    if (title.kind === "topic") {
      const halo = ensureHaloSprite();
      const pad = title.size * 1.6;
      ctx.globalAlpha = alpha;
      if (halo) ctx.drawImage(halo, box.x1 - pad, box.y1 - pad, box.x2 - box.x1 + pad * 2, box.y2 - box.y1 + pad * 2);
    } else if (title.backed) {
      ctx.globalAlpha = alpha * 0.92;
      ctx.fillStyle = palette.bg;
      ctx.fillRect(box.x1 - 2, box.y1, box.x2 - box.x1 + 4, box.y2 - box.y1);
    }
    ctx.font = `${title.weight} ${title.size}px ${palette.font}`;
    const lineY = (i: number): number => title.y + title.lineHeight * i;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = title.kind === "note" && title.priority > 0 ? 3.5 : 4;
    const loud = title.kind === "topic" || title.priority === 0 || title.size > 14.5;
    ctx.fillStyle = title.kind === "topic" && title.priority === 1 ? palette.accent : loud ? palette.fg : palette.fg2;
    title.lines.forEach((line, i) => {
      // A sub-topic title already has its backing under the stars.
      if (title.kind !== "group") ctx.strokeText(line, title.x, lineY(i));
      ctx.fillText(line, title.x, lineY(i));
    });
    if (title.count) {
      ctx.font = `400 12px ${palette.font}`;
      ctx.lineWidth = 3;
      ctx.fillStyle = palette.fg3;
      const y = lineY(title.lines.length - 1) + title.lineHeight / 2 + 8;
      ctx.strokeText(title.count, title.x, y);
      ctx.fillText(title.count, title.x, y);
    }
    ctx.restore();
  }

  /** Light around a note with links: stronger for more of them. */
  function drawGlow(ctx: CanvasRenderingContext2D, glow: HTMLCanvasElement, node: LayoutNode, alpha: number): void {
    const sr = dotScreenRadius(node.r, camera.zoom);
    const weight = Math.min(1, Math.sqrt(node.degree / 24));
    const glowR = palette.isDark ? sr * (3.5 + 4 * weight) + 16 * weight : sr * (2.2 + weight) + 6 * weight;
    const pt = worldToScreen(camera, viewport, node.x, node.y);
    if (pt.x < -glowR || pt.x > viewport.width + glowR || pt.y < -glowR || pt.y > viewport.height + glowR) return;
    ctx.globalAlpha = alpha * (0.3 + 0.7 * weight);
    ctx.drawImage(glow, pt.x - glowR, pt.y - glowR, glowR * 2, glowR * 2);
  }

  /** Solid dot; replaced notes stay hollow with a dashed outline; unlinked ones are smaller and quiet. */
  function drawDot(
    ctx: CanvasRenderingContext2D,
    node: LayoutNode,
    alpha: number,
    state: { selected: boolean; hovered: boolean; highlighted: boolean; ringed: boolean },
  ): void {
    const pt = worldToScreen(camera, viewport, node.x, node.y);
    const sr = dotScreenRadius(node.r, camera.zoom);
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, sr, 0, Math.PI * 2);
    if (node.status === "superseded") {
      ctx.fillStyle = palette.bg;
      ctx.fill();
      ctx.lineWidth = state.selected || state.hovered ? 1.75 : 1.3;
      ctx.strokeStyle = state.selected ? palette.accent : state.hovered || state.highlighted ? palette.fg : palette.fg3;
      ctx.setLineDash([3, 2.5]);
      ctx.stroke();
      ctx.setLineDash([]);
    } else {
      ctx.fillStyle = state.selected
        ? palette.accent
        : node.degree === 0 && !state.hovered && !state.highlighted
          ? palette.fg3
          : palette.fg;
      ctx.fill();
    }
    if (state.ringed) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, sr + 5, 0, Math.PI * 2);
      ctx.lineWidth = 1;
      ctx.strokeStyle = palette.accent;
      ctx.stroke();
    }
  }

  /** Arrows and relation names appear once the topic is large enough on screen. */
  function isClose(map: MapLayout, index: number): boolean {
    if (visibility!.focusRootIndex >= 0 || camera.zoom >= 1.2) return true;
    const topic = map.topicBySlug.get(map.nodes[index].topicSlug);
    return (topic?.radius ?? 0) * camera.zoom > Math.min(viewport.width, viewport.height) * SHOW_ARROWS_AT;
  }

  function measureCached(ctx: CanvasRenderingContext2D, text: string): number {
    const cacheKey = `${ctx.font}\u0000${text}`;
    const cached = textWidthCache.get(cacheKey);
    if (cached !== undefined) return cached;
    const w = ctx.measureText(text).width;
    if (textWidthCache.size > 4000) textWidthCache.clear();
    textWidthCache.set(cacheKey, w);
    return w;
  }

  function tickFrame(): void {
    if (destroyed) return;
    const now = nowMs();
    let keepAnimating = false;

    if (anim) {
      const t = (now - anim.startMs) / anim.durationMs;
      if (t >= 1) {
        camera = { ...anim.to };
        anim = null;
        moving = false;
        invalidateEdgeLayer();
      } else {
        camera = lerpCamera(anim.from, anim.to, t);
        keepAnimating = true;
      }
    }

    if (hoverFadeAnim) {
      const t = Math.max(0, Math.min(1, (now - hoverFadeAnim.startMs) / hoverFadeAnim.durationMs));
      const eased = 1 - (1 - t) * (1 - t);
      hoverFadeMix = hoverFadeAnim.from + (hoverFadeAnim.to - hoverFadeAnim.from) * eased;
      if (t >= 1) {
        hoverFadeMix = hoverFadeAnim.to;
        hoverFadeAnim = null;
      } else {
        keepAnimating = true;
      }
    }

    if (introAnim) {
      const t = Math.max(0, Math.min(1, (now - introAnim.startMs) / introAnim.durationMs));
      introAlpha = 1 - Math.pow(1 - t, 3);
      if (t >= 1) {
        introAlpha = 1;
        introAnim = null;
      } else {
        keepAnimating = true;
      }
    }

    if (stepMorph(now)) keepAnimating = true;

    draw();
    if (keepAnimating) scheduleFrame();
  }

  function draw(): void {
    if (destroyed || !layout || !shown || !visibility) return;
    const started = nowMs();
    if (!palette.bg) palette = readPalette();
    syncCanvasSize(false);
    const ctx = getCtx();
    if (!ctx) return;

    const reusable = baseValid && !deps.getContext && (canvasIsBase || baseCached);
    if (!reusable) {
      drawBase(ctx);
      baseValid = !moving && !anim && !morph && !introAnim && edgeLayerDone;
      canvasIsBase = true;
      baseCached = false;
    } else if (!canvasIsBase || (overlayKey !== null && !baseCached)) {
      if (!baseCached) {
        baseCache ??= doc.createElement("canvas");
        baseCache.width = canvas.width;
        baseCache.height = canvas.height;
        getCtx(baseCache)?.drawImage(canvas, 0, 0);
        baseCached = true;
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.drawImage(baseCache!, 0, 0);
      canvasIsBase = true;
    }

    if (overlayKey !== null && hoverFadeMix > 0) {
      // Keep a clean copy before the highlight goes on top of it.
      if (baseValid && !baseCached && !deps.getContext) {
        baseCache ??= doc.createElement("canvas");
        baseCache.width = canvas.width;
        baseCache.height = canvas.height;
        getCtx(baseCache)?.drawImage(canvas, 0, 0);
        baseCached = true;
      }
      drawHover(ctx);
      canvasIsBase = false;
    }

    drawCount += 1;
    lastDrawMs = nowMs() - started;
  }

  function scaleContext(ctx: CanvasRenderingContext2D): { scaleX: number; scaleY: number } {
    const scaleX = canvas.width > 0 && viewport.width > 0 ? canvas.width / viewport.width : dpr;
    const scaleY = canvas.height > 0 && viewport.height > 0 ? canvas.height / viewport.height : dpr;
    ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
    return { scaleX, scaleY };
  }

  /** The hovered note, its links and its neighbours over the dimmed resting picture. */
  function drawHover(ctx: CanvasRenderingContext2D): void {
    const map = shown!;
    const vis = visibility!;
    const node = map.nodeByKey.get(overlayKey!);
    if (!node || vis.mapHidden[node.index]) return;
    const index = node.index;
    const focused = vis.focusRootIndex >= 0;
    const near = new Set<number>([index]);
    for (const ei of map.edgesByNode[index]) {
      const edge = map.edges[ei];
      const other = edge.fromIndex === index ? edge.toIndex : edge.fromIndex;
      if (!vis.mapHidden[other]) near.add(other);
    }
    const mix = hoverFadeMix;

    scaleContext(ctx);
    ctx.save();
    ctx.globalAlpha = (focused ? 0.6 : 0.8) * mix;
    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, viewport.width, viewport.height);
    ctx.restore();

    const id = `${index}:${camera.x}:${camera.y}:${camera.zoom}`;
    if (hoverLabels?.id !== id) {
      const measure = measureText(ctx);
      let titles: PlannedTitle[];
      if (focused) {
        titles = planFocusTitles({
          layout: map,
          camera,
          viewport,
          visibility: vis,
          measure,
          dotRadius: (r) => dotScreenRadius(r, camera.zoom),
          only: near,
        });
      } else {
        const mapHighlighted = new Uint8Array(map.nodes.length);
        const mapDimmed = new Uint8Array(map.nodes.length);
        for (const i of near) mapHighlighted[i] = 1;
        titles = placeLabels(
          map,
          camera,
          viewport,
          { ...vis, activeEdgeNodeIndex: index, mapHighlighted, mapDimmed },
          (text) => measure(text, 13, 500),
          { candidatesOnly: near, reservedBoxes: [controlsBox()] },
        ).map((label) => ({ ...noteTitle(label, map.nodes[label.nodeIndex].key), backed: true }));
      }
      hoverLabels = { id, titles };
    }
    const titles = hoverLabels.titles;

    const close = isClose(map, index);
    const dotBoxes: ScreenBox[] = [];
    for (const i of near) {
      const pt = worldToScreen(camera, viewport, map.nodes[i].x, map.nodes[i].y);
      const sr = dotScreenRadius(map.nodes[i].r, camera.zoom) + 3;
      dotBoxes.push({ x1: pt.x - sr, y1: pt.y - sr, x2: pt.x + sr, y2: pt.y + sr });
    }
    const reserved = titles.map((title) => title.box);
    const boxes = [...reserved];
    for (const ei of map.edgesByNode[index]) {
      const edge = map.edges[ei];
      if (vis.mapHidden[edge.fromIndex] || vis.mapHidden[edge.toIndex]) continue;
      const relBox = drawActiveEdge(ctx, edge, map.nodes, boxes, dotBoxes, {
        close,
        named: close || focused,
        around: focused ? reserved : [],
        alpha: mix,
      });
      if (relBox) boxes.push(relBox);
    }

    ctx.save();
    const glow = ensureGlowSprite();
    for (const i of near) {
      const other = map.nodes[i];
      if (glow && other.degree >= (palette.isDark ? 2 : 4)) drawGlow(ctx, glow, other, mix);
      const hovered = i === index;
      drawDot(ctx, other, mix, { selected: false, hovered, highlighted: true, ringed: hovered });
    }
    ctx.restore();
    for (const title of titles) drawTitle(ctx, title, mix * title.alpha);
  }

  function drawBase(ctx: CanvasRenderingContext2D): void {
    const map = shown!;
    const vis = visibility!;
    const vw = viewport.width;
    const vh = viewport.height;
    const { scaleX, scaleY } = scaleContext(ctx);
    const worldBox = visibleWorldBounds(camera, viewport, 60);
    const effectiveLineWidth = 1 / Math.max(1, scaleX);

    ctx.globalAlpha = 1;
    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, vw, vh);

    // Apply first-open fade-in cleanly over the canvas content.
    ctx.save();
    const contentAlpha = introAlpha;
    const focused = vis.focusRootIndex >= 0;
    const measure = measureText(ctx);

    // Titles are placed first, so that lines in Focus can go around them.
    const titles = focused
      ? planFocusTitles({
          layout: map,
          camera,
          viewport,
          visibility: vis,
          measure,
          dotRadius: (r) => dotScreenRadius(r, camera.zoom),
        })
      : planTitles({
          layout: map,
          groups,
          camera,
          viewport,
          visibility: vis,
          fitZoom,
          measure,
          countLabel: (count) =>
            i18n.t(count === 1 ? "constellation.topic.notes.one" : "constellation.topic.notes.other", {
              count: i18n.formatNumber(count),
            }),
          reservedBoxes: [controlsBox()],
          maxNotes: moving ? 60 : 180,
        });
    // Relation names keep clear of note titles and of any big title that is still loud.
    const reservedBoxes: ScreenBox[] = [
      controlsBox(),
      ...titles.filter((title) => title.kind === "note" || title.alpha >= 0.5).map((title) => title.box),
    ];
    const around = focused ? titles.map((title) => title.box) : [];

    // 1. Base edges (thin, straight, --fg at ~25%, trimmed to dot edges, drawn BEFORE dots).
    let drawnEdges = 0;
    const totalEdges = map.edges.length;
    const useLargeRestCache = !focused && !moving && totalEdges > MAX_MOVING_EDGES;
    const activeNode = vis.activeEdgeNodeIndex;
    const activeEdgeSet = new Set<number>();
    // In Focus the focused note's links stay marked while a neighbour is hovered.
    const markedNode = focused ? vis.focusRootIndex : activeNode;
    if (markedNode >= 0) {
      for (const ei of map.edgesByNode[markedNode]) activeEdgeSet.add(ei);
    }

    if (useLargeRestCache) {
      const layerCtx = ensureEdgeLayer();
      if (layerCtx && edgeLayerCanvas) {
        if (!edgeLayerDone) {
          layerCtx.save();
          layerCtx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
          layerCtx.strokeStyle = palette.fg;
          layerCtx.lineWidth = effectiveLineWidth;
          const end = Math.min(totalEdges, edgeLayerCursor + REST_EDGE_SLICE);
          for (let i = edgeLayerCursor; i < end; i += 1) {
            const edge = map.edges[i];
            if (activeEdgeSet.has(i)) continue;
            if (drawSingleBaseEdge(layerCtx, edge, map.nodes, vis, worldBox)) {
              drawnEdges += 1;
            }
          }
          layerCtx.restore();
          edgeLayerCursor = end;
          if (edgeLayerCursor >= totalEdges) {
            edgeLayerDone = true;
          } else {
            scheduleFrame();
          }
        }
        ctx.save();
        ctx.globalAlpha = contentAlpha;
        ctx.drawImage(edgeLayerCanvas, 0, 0, vw, vh);
        ctx.restore();
      } else {
        ctx.save();
        ctx.strokeStyle = palette.fg;
        ctx.lineWidth = effectiveLineWidth;
        for (let i = 0; i < totalEdges; i += 1) {
          if (activeEdgeSet.has(i)) continue;
          if (drawSingleBaseEdge(ctx, map.edges[i], map.nodes, vis, worldBox)) {
            drawnEdges += 1;
          }
        }
        ctx.restore();
        edgeLayerDone = true;
      }
    } else {
      const cap = totalEdges > MAX_MOVING_EDGES ? MAX_MOVING_EDGES : totalEdges;
      ctx.save();
      ctx.strokeStyle = palette.fg;
      ctx.lineWidth = effectiveLineWidth;
      const drawnIndices = new Set<number>();

      const priorityNodes: number[] = [];
      if (vis.focusRootIndex >= 0) priorityNodes.push(vis.focusRootIndex);
      if (activeNode >= 0 && activeNode !== vis.focusRootIndex) priorityNodes.push(activeNode);
      for (const pn of priorityNodes) {
        for (const ei of map.edgesByNode[pn]) {
          if (drawnEdges >= cap || drawnIndices.has(ei) || activeEdgeSet.has(ei)) continue;
          drawnIndices.add(ei);
          if (drawSingleBaseEdge(ctx, map.edges[ei], map.nodes, vis, worldBox)) {
            drawnEdges += 1;
          }
        }
      }
      for (let i = 0; i < totalEdges && drawnEdges < cap; i += 1) {
        if (drawnIndices.has(i) || activeEdgeSet.has(i)) continue;
        if (focused && !vis.mapHidden[map.edges[i].fromIndex] && !vis.mapHidden[map.edges[i].toIndex]) {
          const a = worldToScreen(camera, viewport, map.nodes[map.edges[i].fromIndex].x, map.nodes[map.edges[i].fromIndex].y);
          const b = worldToScreen(camera, viewport, map.nodes[map.edges[i].toIndex].x, map.nodes[map.edges[i].toIndex].y);
          ctx.globalAlpha = 0.3;
          strokeAround(ctx, a.x, a.y, b.x, b.y, around);
          drawnEdges += 1;
          continue;
        }
        if (drawSingleBaseEdge(ctx, map.edges[i], map.nodes, vis, worldBox)) {
          drawnEdges += 1;
        }
      }
      ctx.restore();
    }

    // 2. Active edges (arrows + non-overlapping relation labels on hovered or selected note).
    if (activeEdgeSet.size > 0) {
      const activeDotBoxes: ScreenBox[] = [];
      for (const idx of vis.activeNeighborSet) {
        if (vis.mapHidden[idx]) continue;
        const n = map.nodes[idx];
        const pt = worldToScreen(camera, viewport, n.x, n.y);
        const sr = dotScreenRadius(n.r, camera.zoom) + 3;
        activeDotBoxes.push({ x1: pt.x - sr, y1: pt.y - sr, x2: pt.x + sr, y2: pt.y + sr });
      }
      for (const ei of activeEdgeSet) {
        const edge = map.edges[ei];
        if (vis.mapHidden[edge.fromIndex] || vis.mapHidden[edge.toIndex]) continue;
        const close = isClose(map, markedNode);
        const named = focused ? activeEdgeSet.size <= FOCUS_NAMED_LINKS : close;
        const relBox = drawActiveEdge(ctx, edge, map.nodes, reservedBoxes, activeDotBoxes, { close, named, around });
        if (relBox) reservedBoxes.push(relBox);
        drawnEdges += 1;
      }
    }

    const soft = softSelection();
    const nodeDim = (i: number): number =>
      vis.mapDimmed[i] === 1 ? 0.16 : soft && !vis.activeNeighborSet.has(i) ? 0.5 : 1;

    for (const title of titles) {
      if (title.kind === "group") drawTitleBacking(ctx, title, contentAlpha * title.alpha);
    }
    const quiet = quietDots(titles, measure);
    const underTitle = (node: LayoutNode): number => {
      const pt = worldToScreen(camera, viewport, node.x, node.y);
      return quiet(pt.x, pt.y, dotScreenRadius(node.r, camera.zoom));
    };

    // 3. Star light: stronger for notes with more links.
    const glow = ensureGlowSprite();
    if (glow) {
      ctx.save();
      // In light mode only the hubs carry it; while a very large map moves, only the bigger stars.
      const least = moving && map.nodes.length > 2_500 ? 8 : palette.isDark ? 2 : 4;
      for (let i = 0; i < map.nodes.length; i += 1) {
        if (vis.mapHidden[i] || map.nodes[i].degree < least) continue;
        drawGlow(ctx, glow, map.nodes[i], contentAlpha * nodeDim(i) * underTitle(map.nodes[i]));
      }
      ctx.restore();
    }

    // 4. Dots.
    let drawnNodes = 0;
    ctx.save();
    for (let i = 0; i < map.nodes.length; i += 1) {
      if (vis.mapHidden[i]) continue;
      const node = map.nodes[i];
      if (
        node.x + node.r < worldBox.minX ||
        node.x - node.r > worldBox.maxX ||
        node.y + node.r < worldBox.minY ||
        node.y - node.r > worldBox.maxY
      ) {
        continue;
      }
      const selected = i === vis.activeEdgeNodeIndex;
      const highlighted = vis.mapHighlighted[i] === 1;
      const own = node.degree === 0 && !highlighted && !selected ? node.brightness : 1;
      const under = selected || highlighted ? 1 : underTitle(node);
      drawDot(ctx, node, contentAlpha * own * nodeDim(i) * under, {
        selected,
        hovered: false,
        highlighted,
        ringed: selected || (vis.searchMatches.length > 0 && highlighted),
      });
      drawnNodes += 1;
    }
    ctx.restore();

    // 5. Titles, over the stars.
    topicHitTargets = [];
    groupHitTargets = [];
    let labels = 0;
    let topics = 0;
    let subs = 0;
    for (const title of titles) {
      drawTitle(ctx, title, contentAlpha * title.alpha);
      if (title.kind === "note") labels += 1;
      else if (title.kind === "topic") {
        topics += 1;
        if (title.alpha >= 0.35) topicHitTargets.push({ slug: title.id, box: title.box });
      } else {
        subs += 1;
        // Once it has arrived at its note it is a note title, not a way into the group.
        if (title.alpha >= 0.35 && title.size > 14.5) groupHitTargets.push({ slug: title.id, box: title.box });
      }
    }

    ctx.restore();

    lastEdgeCount = drawnEdges;
    lastLabelCount = labels;
    lastNodeCount = drawnNodes;
    lastTopicTitleCount = topics;
    lastSubTitleCount = subs;
  }

  function pointerCoords(event: PointerEvent | WheelEvent): { x: number; y: number } {
    const rect = canvas.getBoundingClientRect();
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
  }

  const onWheel = (event: WheelEvent): void => {
    if (destroyed || !layout) return;
    event.preventDefault();
    anim = null;
    setLegendOpen(false);
    const pt = pointerCoords(event);
    const rawFactor = Math.exp(-event.deltaY * 0.0015);
    const factor = Math.max(0.75, Math.min(1.35, rawFactor));
    camera = zoomAtPoint(camera, viewport, pt.x, pt.y, factor, limits);
    markMoving();
    scheduleFrame();
  };

  const onPointerDown = (event: PointerEvent): void => {
    if (destroyed || !layout) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    anim = null;
    setLegendOpen(false);
    const pt = pointerCoords(event);
    activePointers.set(event.pointerId, pt);
    try {
      canvas.setPointerCapture?.(event.pointerId);
    } catch {
      // Ignore synthetic events without active pointer capture.
    }
    if (activePointers.size === 1) {
      dragStart = {
        id: event.pointerId,
        startX: pt.x,
        startY: pt.y,
        lastX: pt.x,
        lastY: pt.y,
        maxDist: 0,
      };
      pinchState = null;
    } else if (activePointers.size === 2) {
      dragStart = null;
      const [p1, p2] = [...activePointers.values()];
      pinchState = {
        dist: Math.max(1, Math.hypot(p2.x - p1.x, p2.y - p1.y)),
        midX: (p1.x + p2.x) / 2,
        midY: (p1.y + p2.y) / 2,
      };
    }
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (destroyed || !layout) return;
    const pt = pointerCoords(event);

    if (activePointers.has(event.pointerId)) {
      activePointers.set(event.pointerId, pt);
      if (activePointers.size === 2 && pinchState) {
        const [p1, p2] = [...activePointers.values()];
        const nextDist = Math.max(1, Math.hypot(p2.x - p1.x, p2.y - p1.y));
        const nextMidX = (p1.x + p2.x) / 2;
        const nextMidY = (p1.y + p2.y) / 2;
        const factor = nextDist / pinchState.dist;
        camera = panByScreen(camera, nextMidX - pinchState.midX, nextMidY - pinchState.midY);
        camera = zoomAtPoint(camera, viewport, nextMidX, nextMidY, factor, limits);
        pinchState = { dist: nextDist, midX: nextMidX, midY: nextMidY };
        markMoving();
        scheduleFrame();
        return;
      }
      if (dragStart && dragStart.id === event.pointerId) {
        const totalDist = Math.hypot(pt.x - dragStart.startX, pt.y - dragStart.startY);
        if (totalDist > dragStart.maxDist) dragStart.maxDist = totalDist;
        if (dragStart.maxDist > DRAG_THRESHOLD_PX) {
          camera = panByScreen(camera, pt.x - dragStart.lastX, pt.y - dragStart.lastY);
          markMoving();
          scheduleFrame();
        }
        dragStart.lastX = pt.x;
        dragStart.lastY = pt.y;
        return;
      }
    }

    if (event.pointerType !== "mouse" || event.buttons !== 0 || moving || anim || morph) return;
    const { node, title } = targetAt(pt.x, pt.y);
    canvas.style.cursor = node || title ? "pointer" : "grab";
    const nextKey = node ? node.key : null;
    if (nextKey === hoveredKey) {
      if (hoverTimer !== null) clearTimeout(hoverTimer);
      hoverTimer = null;
      pendingHover = null;
      return;
    }
    if (nextKey === null) {
      if (hoverTimer !== null) clearTimeout(hoverTimer);
      hoverTimer = null;
      pendingHover = null;
      setHover(null);
      return;
    }
    if (nextKey === pendingHover) return;
    if (hoverTimer !== null) clearTimeout(hoverTimer);
    pendingHover = nextKey;
    hoverTimer = setTimeout(() => {
      hoverTimer = null;
      pendingHover = null;
      if (!destroyed && !moving) setHover(nextKey);
    }, HOVER_REST_MS);
  };

  /** What is under the pointer. A star wins over a title only when it is really on it. */
  function targetAt(
    x: number,
    y: number,
  ): { node: LayoutNode | null; title: { kind: "topic" | "group"; id: string } | null } {
    if (!pickIndex || !shown || !visibility) return { node: null, title: null };
    const node = pickNodeAtScreen(pickIndex, shown, camera, viewport, x, y, visibility.mapHidden);
    const topic = pickTopicAtScreen(topicHitTargets, x, y);
    const group = pickTopicAtScreen(groupHitTargets, x, y);
    const title = topic
      ? ({ kind: "topic", id: topic } as const)
      : group
        ? ({ kind: "group", id: group } as const)
        : null;
    if (node && title) {
      const p = worldToScreen(camera, viewport, node.x, node.y);
      const near = Math.hypot(p.x - x, p.y - y) <= dotScreenRadius(node.r, camera.zoom) + 3;
      return near ? { node, title: null } : { node: null, title };
    }
    return { node, title };
  }

  function focusOnGroup(hubKey: string): void {
    const group = groups.find((g) => g.hubKey === hubKey);
    const topic = group && layout?.topicBySlug.get(group.topicSlug);
    if (!group || !topic) return;
    const zoom = Math.min(limits.maxZoom, Math.max(camera.zoom, zoomForNotes(topic.radius, viewport)));
    moveCameraTo({ x: group.x, y: group.y, zoom });
  }

  const finishPointer = (event: PointerEvent, allowClick: boolean): void => {
    if (destroyed) return;
    const pt = pointerCoords(event);
    const wasDrag = dragStart && dragStart.id === event.pointerId ? dragStart : null;
    activePointers.delete(event.pointerId);
    try {
      canvas.releasePointerCapture?.(event.pointerId);
    } catch {
      // ignore
    }
    if (activePointers.size < 2) pinchState = null;
    if (wasDrag) dragStart = null;

    if (
      allowClick &&
      wasDrag &&
      wasDrag.maxDist <= DRAG_THRESHOLD_PX &&
      layout &&
      pickIndex &&
      visibility
    ) {
      const { node, title } = targetAt(pt.x, pt.y);
      if (node) deps.onSelectNode(node, canvas);
      else if (title?.kind === "topic") deps.onSelectTopic(title.id);
      else if (title) focusOnGroup(title.id);
    }
  };

  const onPointerUp = (event: PointerEvent): void => finishPointer(event, true);
  const onPointerCancel = (event: PointerEvent): void => finishPointer(event, false);
  const onPointerLeave = (): void => {
    if (destroyed) return;
    if (hoverTimer !== null) clearTimeout(hoverTimer);
    hoverTimer = null;
    pendingHover = null;
    setHover(null);
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (destroyed || !layout) return;
    switch (event.key) {
      case "+":
      case "=":
        event.preventDefault();
        zoomBy(KEY_ZOOM_STEP);
        break;
      case "-":
      case "_":
        event.preventDefault();
        zoomBy(1 / KEY_ZOOM_STEP);
        break;
      case "0":
        event.preventDefault();
        fitAll();
        break;
      case "ArrowUp":
        event.preventDefault();
        panBy(0, KEY_PAN_PX);
        break;
      case "ArrowDown":
        event.preventDefault();
        panBy(0, -KEY_PAN_PX);
        break;
      case "ArrowLeft":
        event.preventDefault();
        panBy(KEY_PAN_PX, 0);
        break;
      case "ArrowRight":
        event.preventDefault();
        panBy(-KEY_PAN_PX, 0);
        break;
      case "Escape":
        event.preventDefault();
        if (!legend.hidden) {
          setLegendOpen(false);
          break;
        }
        deps.onEscape?.();
        break;
      default:
        break;
    }
  };

  canvas.addEventListener("wheel", onWheel, { passive: false });
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerCancel);
  canvas.addEventListener("pointerleave", onPointerLeave);
  canvas.addEventListener("keydown", onKeyDown);

  // Observe exact device-pixel box when supported so 100%, 150%, 175% DPI stay razor sharp.
  const onResized = (): void => {
    if (arrangement) {
      arrange();
      fitAll(true);
    }
    scheduleFrame();
  };

  let resizeObserver: ResizeObserver | null = null;
  if (win && typeof win.ResizeObserver === "function") {
    resizeObserver = new win.ResizeObserver((entries) => {
      if (destroyed) return;
      const entry = entries[0];
      const dpBox = entry?.devicePixelContentBoxSize?.[0];
      if (dpBox && dpBox.inlineSize > 0 && dpBox.blockSize > 0) {
        backingSize = {
          width: Math.round(dpBox.inlineSize),
          height: Math.round(dpBox.blockSize),
        };
      } else {
        backingSize = null;
      }
      if (syncCanvasSize(true)) onResized();
    });
    try {
      resizeObserver.observe(wrap, { box: "device-pixel-content-box" });
    } catch {
      resizeObserver.observe(wrap);
    }
  }
  const onWindowResize = (): void => {
    if (destroyed) return;
    backingSize = null;
    if (syncCanvasSize(true)) onResized();
  };
  win?.addEventListener("resize", onWindowResize);

  let themeObserver: MutationObserver | null = null;
  if (win && typeof win.MutationObserver === "function") {
    themeObserver = new win.MutationObserver(() => {
      if (!destroyed) refreshTheme();
    });
    themeObserver.observe(doc.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-density", "data-reduced-motion"],
    });
  }
  const colorSchemeMedia = win?.matchMedia?.("(prefers-color-scheme: dark)") ?? null;
  const onColorSchemeChange = (): void => {
    if (!destroyed) refreshTheme();
  };
  colorSchemeMedia?.addEventListener?.("change", onColorSchemeChange);

  function fitAll(instant = false): void {
    if (!layout) return;
    syncCanvasSize(false);
    if (arrangement) {
      moveCameraTo(fitBounds(arrangement.bounds, viewport, limits, FIT_PADDING), instant);
      return;
    }
    limits = computeZoomLimits(layout.bounds, viewport);
    const target = fitBounds(layout.bounds, viewport, limits, FIT_PADDING);
    fitZoom = target.zoom;
    ambientBaseZoom = target.zoom;
    hasFittedOnce = true;
    moveCameraTo(target, instant);
  }

  function focusOnTopic(slug: string, instant = false): void {
    if (!layout) return;
    const topic = layout.topicBySlug.get(slug);
    if (!topic) return;
    syncCanvasSize(false);
    // The topic fills about 85% of the map's height (or width, when the window is narrow).
    const zoom = Math.min(
      (viewport.height * 0.85) / Math.max(1, topic.bottomY - topic.topY),
      (viewport.width * 0.85) / Math.max(1, topic.radius * 2.2),
      limits.maxZoom,
    );
    moveCameraTo({ x: topic.x, y: (topic.topY + topic.bottomY) / 2, zoom }, instant);
  }

  function focusOnNode(key: string, instant = false): void {
    if (!layout) return;
    const node = layout.nodeByKey.get(key);
    if (!node) return;
    syncCanvasSize(false);
    const targetZoom = Math.max(camera.zoom, Math.min(limits.maxZoom, Math.max(1.25, fitZoom * 2.2)));
    moveCameraTo({ x: node.x, y: node.y, zoom: targetZoom }, instant);
  }

  function ensureNodeInView(key: string): void {
    if (!shown) return;
    const node = shown.nodeByKey.get(key);
    if (!node) return;
    syncCanvasSize(true);
    const pt = worldToScreen(camera, viewport, node.x, node.y);
    const margin = 64;
    let panDx = 0;
    let panDy = 0;
    if (pt.x > viewport.width - margin) panDx = viewport.width - margin - pt.x;
    else if (pt.x < margin) panDx = margin - pt.x;
    if (pt.y > viewport.height - margin) panDy = viewport.height - margin - pt.y;
    else if (pt.y < margin) panDy = margin - pt.y;
    if (Math.abs(panDx) < 1 && Math.abs(panDy) < 1) return;
    const target = panByScreen(camera, panDx, panDy);
    moveCameraTo(target, false);
  }

  function focusOnVisible(instant = false): void {
    if (!layout || !visibility) return;
    if (arrangement) {
      fitAll(instant);
      return;
    }
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    let count = 0;
    for (let i = 0; i < layout.nodes.length; i += 1) {
      if (visibility.mapHidden[i]) continue;
      const node = layout.nodes[i];
      if (node.x - node.r < minX) minX = node.x - node.r;
      if (node.x + node.r > maxX) maxX = node.x + node.r;
      if (node.y - node.r < minY) minY = node.y - node.r;
      if (node.y + node.r > maxY) maxY = node.y + node.r;
      count += 1;
    }
    if (count === 0) return;
    syncCanvasSize(false);
    const pad = count === 1 ? 120 : 48;
    const target = fitBounds(
      { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad },
      viewport,
      limits,
      FIT_PADDING,
    );
    moveCameraTo(target, instant);
  }

  function zoomBy(factor: number): void {
    if (!layout) return;
    anim = null;
    setLegendOpen(false);
    camera = zoomAtPoint(camera, viewport, viewport.width / 2, viewport.height / 2, factor, limits);
    markMoving();
    scheduleFrame();
  }

  function panBy(dx: number, dy: number): void {
    if (!layout) return;
    anim = null;
    camera = panByScreen(camera, dx, dy);
    markMoving();
    scheduleFrame();
  }

  function refreshTheme(): void {
    palette = readPalette();
    glowSprite = null;
    haloSprite = null;
    textWidthCache.clear();
    invalidateEdgeLayer();
    scheduleFrame();
  }

  function refreshLabels(): void {
    invalidateEdgeLayer();
    hint.textContent = i18n.t("constellation.map.hint");
    canvas.setAttribute("aria-label", i18n.t("constellation.map.label"));
    legend.textContent = i18n.t("constellation.legend");
    aboutBtn.setAttribute("aria-label", i18n.t("constellation.controls.about"));
    zoomInBtn.setAttribute("aria-label", i18n.t("constellation.controls.zoomIn"));
    zoomOutBtn.setAttribute("aria-label", i18n.t("constellation.controls.zoomOut"));
    const fitSpan = fitBtn.querySelector("span");
    if (fitSpan) fitSpan.textContent = i18n.t("constellation.controls.fitAll");
    textWidthCache.clear();
    scheduleFrame();
  }

  return {
    element: wrap,
    canvas,
    setLayout(nextLayout, options) {
      layout = nextLayout;
      const nodes = nextLayout.nodes.map((node) => ({ ...node }));
      shown = { ...nextLayout, nodes, nodeByKey: new Map(nodes.map((node) => [node.key, node])) };
      groups = findSubTopics(nextLayout);
      arrangement = null;
      morph = null;
      pickIndex = createPickIndex(shown);
      clearHover();
      hoveredKey = null;
      hoverFadeMix = 0;
      hoverFadeAnim = null;
      palette = readPalette();
      syncCanvasSize(false);
      limits = computeZoomLimits(nextLayout.bounds, viewport);
      const fit = fitBounds(nextLayout.bounds, viewport, limits, FIT_PADDING);
      fitZoom = fit.zoom;
      ambientBaseZoom = fit.zoom;
      invalidateEdgeLayer();
      if (!options?.preserveCamera) {
        camera = fit;
        hasFittedOnce = true;
      }
      if (!hasPlayedIntro) {
        hasPlayedIntro = true;
        if (reducedMotion() || deps.getContext) {
          introAlpha = 1;
          introAnim = null;
        } else {
          introAlpha = 0;
          introAnim = { startMs: nowMs(), durationMs: INTRO_FADE_MS };
        }
      }
      scheduleFrame();
    },
    setVisibility(nextVisibility) {
      visibility = nextVisibility;
      // Reshape only when Focus starts, changes or ends; hovering must not move anything.
      if (nextVisibility.focusRootIndex >= 0 || arrangement) arrange();
      invalidateEdgeLayer();
      scheduleFrame();
    },
    fitAll,
    focusOnTopic,
    focusOnNode,
    ensureNodeInView,
    focusOnVisible,
    zoomBy,
    panBy,
    getCamera: () => ({ ...camera }),
    setCamera(nextCamera) {
      anim = null;
      camera = { ...nextCamera };
      invalidateEdgeLayer();
      scheduleFrame();
    },
    refreshTheme,
    refreshLabels,
    getStats: () => ({
      drawCount,
      lastDrawMs,
      lastEdgeCount,
      lastLabelCount,
      lastNodeCount,
      lastTopicTitleCount,
      lastSubTitleCount,
      isRestingComplete:
        !moving && edgeLayerDone && anim === null && morph === null && hoverFadeAnim === null && introAnim === null,
    }),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelFrame();
      if (restTimer !== null) {
        clearTimeout(restTimer);
        restTimer = null;
      }
      resizeObserver?.disconnect();
      resizeObserver = null;
      themeObserver?.disconnect();
      themeObserver = null;
      win?.removeEventListener("resize", onWindowResize);
      colorSchemeMedia?.removeEventListener?.("change", onColorSchemeChange);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerCancel);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      canvas.removeEventListener("keydown", onKeyDown);
      activePointers.clear();
      dragStart = null;
      pinchState = null;
      // Decision 12: Lock must destroy the canvas backing store, sprites, graph, and label cache.
      canvas.width = 0;
      canvas.height = 0;
      if (edgeLayerCanvas) {
        edgeLayerCanvas.width = 0;
        edgeLayerCanvas.height = 0;
      }
      edgeLayerCanvas = null;
      edgeLayerCtx = null;
      for (const sprite of [glowSprite, haloSprite, baseCache]) {
        if (!sprite) continue;
        sprite.width = 0;
        sprite.height = 0;
      }
      glowSprite = null;
      haloSprite = null;
      baseCache = null;
      hoverLabels = null;
      if (hoverTimer !== null) clearTimeout(hoverTimer);
      hoverTimer = null;
      groups = [];
      shown = null;
      arrangement = null;
      morph = null;
      textWidthCache.clear();
      topicHitTargets = [];
      groupHitTargets = [];
      layout = null;
      pickIndex = null;
      visibility = null;
      wrap.remove();
    },
  };
}
