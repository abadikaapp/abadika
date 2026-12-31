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
import { boxesIntersect, placeLabels, type ScreenBox } from "./label-placement.js";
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
import type { VisibilityState } from "./visibility.js";

export interface CanvasMapViewDeps {
  doc: Document;
  i18n: Ui2I18nController;
  onSelectNode(node: LayoutNode, opener: HTMLElement): void;
  onSelectTopic(slug: string): void;
  onHoverChange?(key: string | null): void;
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
const INTRO_FADE_MS = 300;
const FIT_PADDING = DEFAULT_FIT_PADDING;
const KEY_PAN_PX = 84;
const KEY_ZOOM_STEP = 1.25;
const FALLBACK_WIDTH = 960;
const FALLBACK_HEIGHT = 600;
const GLOW_SPRITE_SIZE = 64;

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
  legend.textContent = i18n.t("constellation.legend");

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
  controls.append(zoomInBtn, zoomOutBtn, fitBtn);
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
  let hoveredKey: string | null = null;
  let palette: ThemePalette = readPalette();
  const textWidthCache = new Map<string, number>();

  // Cached 64x64 hub starlight glow sprite (dark mode only, built from --fg token only).
  let glowSprite: HTMLCanvasElement | null = null;
  let glowSpriteColor = "";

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

  function ensureGlowSprite(): HTMLCanvasElement | null {
    if (!palette.isDark || !palette.fg || deps.getContext) return null;
    if (glowSprite && glowSpriteColor === palette.fg) return glowSprite;
    const sprite = doc.createElement("canvas");
    sprite.width = GLOW_SPRITE_SIZE;
    sprite.height = GLOW_SPRITE_SIZE;
    const sctx = getCtx(sprite);
    if (!sctx) return null;
    const half = GLOW_SPRITE_SIZE / 2;
    sctx.clearRect(0, 0, GLOW_SPRITE_SIZE, GLOW_SPRITE_SIZE);
    sctx.fillStyle = palette.fg;
    // Build a smooth radial falloff purely via concentric token-filled disks (zero colour literals).
    const steps = 16;
    for (let i = 0; i < steps; i += 1) {
      const t = i / (steps - 1); // 0 = outermost, 1 = core
      const r = half * (1 - t * 0.86);
      const alpha = 0.005 + t * t * 0.017;
      sctx.globalAlpha = alpha;
      sctx.beginPath();
      sctx.arc(half, half, r, 0, Math.PI * 2);
      sctx.fill();
    }
    glowSprite = sprite;
    glowSpriteColor = palette.fg;
    return glowSprite;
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
    edgeLayerCursor = 0;
    edgeLayerDone = !layout || layout.edges.length <= MAX_MOVING_EDGES;
    if (edgeLayerCtx && edgeLayerCanvas) {
      edgeLayerCtx.setTransform(1, 0, 0, 1, 0, 0);
      edgeLayerCtx.clearRect(0, 0, edgeLayerCanvas.width, edgeLayerCanvas.height);
    }
  }

  function markMoving(): void {
    moving = true;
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
    const dimAlpha = hoveredKey !== null ? baseAlpha * (1 - 0.84 * hoverFadeMix) : 0.05;
    ctx.globalAlpha = dimmed ? dimAlpha : baseAlpha;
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
    const showArrow = clearLen >= 16;
    const startPad = ra + 1;
    const endPad = showArrow ? rb + 3 : rb + 1;
    const x1 = pa.x + ux * startPad;
    const y1 = pa.y + uy * startPad;
    const x2 = pb.x - ux * endPad;
    const y2 = pb.y - uy * endPad;

    ctx.save();
    ctx.strokeStyle = palette.accent;
    ctx.fillStyle = palette.accent;
    ctx.lineWidth = 1.5;
    ctx.globalAlpha = 0.92;
    ctx.setLineDash(edge.rel === "supersedes" ? [5, 4] : []);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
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
    if (clearLen >= 52) {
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

    draw();
    if (keepAnimating) scheduleFrame();
  }

  function draw(): void {
    if (destroyed || !layout || !visibility) return;
    const started = nowMs();
    if (!palette.bg) palette = readPalette();
    syncCanvasSize(false);
    const ctx = getCtx();
    if (!ctx) return;

    const vw = viewport.width;
    const vh = viewport.height;
    const scaleX = canvas.width > 0 && vw > 0 ? canvas.width / vw : dpr;
    const scaleY = canvas.height > 0 && vh > 0 ? canvas.height / vh : dpr;
    const vis = visibility;
    const worldBox = visibleWorldBounds(camera, viewport, 60);
    const effectiveLineWidth = 1 / Math.max(1, scaleX);

    ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, vw, vh);

    // Apply first-open fade-in cleanly over the canvas content.
    ctx.save();
    const contentAlpha = introAlpha;

    const reservedBoxes: ScreenBox[] = [
      // Bottom-right corner zoom controls.
      { x1: Math.max(0, vw - 172), y1: Math.max(0, vh - 48), x2: vw, y2: vh },
      // Bottom-left quiet one-line legend.
      { x1: 0, y1: Math.max(0, vh - 34), x2: Math.min(vw, 540), y2: vh },
    ];

    // Precompute visible dot screen boxes so topic titles never touch any dot.
    const visibleDotBoxes: ScreenBox[] = [];
    for (let i = 0; i < layout.nodes.length; i += 1) {
      if (vis.mapHidden[i]) continue;
      const node = layout.nodes[i];
      if (
        node.x + node.r < worldBox.minX ||
        node.x - node.r > worldBox.maxX ||
        node.y + node.r < worldBox.minY ||
        node.y - node.r > worldBox.maxY
      ) {
        continue;
      }
      const pt = worldToScreen(camera, viewport, node.x, node.y);
      const sr = dotScreenRadius(node.r, camera.zoom) + 1;
      visibleDotBoxes.push({ x1: pt.x - sr, y1: pt.y - sr, x2: pt.x + sr, y2: pt.y + sr });
    }

    // 1. Base edges (thin, straight, --fg at ~25%, trimmed to dot edges, drawn BEFORE dots).
    let drawnEdges = 0;
    const totalEdges = layout.edges.length;
    const useLargeRestCache =
      !moving && hoveredKey === null && hoverFadeMix === 0 && totalEdges > MAX_MOVING_EDGES;
    const activeNode = vis.activeEdgeNodeIndex;
    const activeEdgeSet = new Set<number>();
    if (activeNode >= 0) {
      for (const ei of layout.edgesByNode[activeNode]) activeEdgeSet.add(ei);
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
            const edge = layout.edges[i];
            if (activeEdgeSet.has(i)) continue;
            if (drawSingleBaseEdge(layerCtx, edge, layout.nodes, vis, worldBox)) {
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
          if (drawSingleBaseEdge(ctx, layout.edges[i], layout.nodes, vis, worldBox)) {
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
        for (const ei of layout.edgesByNode[pn]) {
          if (drawnEdges >= cap || drawnIndices.has(ei) || activeEdgeSet.has(ei)) continue;
          drawnIndices.add(ei);
          if (drawSingleBaseEdge(ctx, layout.edges[ei], layout.nodes, vis, worldBox)) {
            drawnEdges += 1;
          }
        }
      }
      for (let i = 0; i < totalEdges && drawnEdges < cap; i += 1) {
        if (drawnIndices.has(i) || activeEdgeSet.has(i)) continue;
        if (drawSingleBaseEdge(ctx, layout.edges[i], layout.nodes, vis, worldBox)) {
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
        const n = layout.nodes[idx];
        const pt = worldToScreen(camera, viewport, n.x, n.y);
        const sr = dotScreenRadius(n.r, camera.zoom) + 3;
        activeDotBoxes.push({ x1: pt.x - sr, y1: pt.y - sr, x2: pt.x + sr, y2: pt.y + sr });
      }
      for (const ei of activeEdgeSet) {
        const edge = layout.edges[ei];
        if (vis.mapHidden[edge.fromIndex] || vis.mapHidden[edge.toIndex]) continue;
        const relBox = drawActiveEdge(ctx, edge, layout.nodes, reservedBoxes, activeDotBoxes);
        if (relBox) reservedBoxes.push(relBox);
        drawnEdges += 1;
      }
    }

    // 3. Soft hub starlight glow in dark mode only (offscreen sprite, zero colour literals).
    const glow = ensureGlowSprite();
    if (glow) {
      ctx.save();
      for (let i = 0; i < layout.nodes.length; i += 1) {
        if (vis.mapHidden[i]) continue;
        const node = layout.nodes[i];
        if (node.degree < 4) continue;
        if (
          node.x + node.r * 5 < worldBox.minX ||
          node.x - node.r * 5 > worldBox.maxX ||
          node.y + node.r * 5 < worldBox.minY ||
          node.y - node.r * 5 > worldBox.maxY
        ) {
          continue;
        }
        const pt = worldToScreen(camera, viewport, node.x, node.y);
        const sr = dotScreenRadius(node.r, camera.zoom);
        const isDimmed = vis.mapDimmed[i] === 1;
        const dimScale = isDimmed
          ? hoveredKey !== null
            ? 1 - 0.85 * hoverFadeMix
            : 0.16
          : 1;
        const hubStrength = Math.min(1, 0.45 + Math.sqrt(node.degree) * 0.12);
        const glowR = sr * 3.6 + Math.min(16, Math.sqrt(node.degree) * 2.4);
        ctx.globalAlpha = contentAlpha * dimScale * hubStrength;
        ctx.drawImage(glow, pt.x - glowR, pt.y - glowR, glowR * 2, glowR * 2);
      }
      ctx.restore();
    }

    // 4. Solid dots (unlinked smaller in --fg-3; linked solid --fg growing with degree;
    //    superseded hollow with dashed outline).
    let drawnNodes = 0;
    for (let i = 0; i < layout.nodes.length; i += 1) {
      if (vis.mapHidden[i]) continue;
      const node = layout.nodes[i];
      if (
        node.x + node.r < worldBox.minX ||
        node.x - node.r > worldBox.maxX ||
        node.y + node.r < worldBox.minY ||
        node.y - node.r > worldBox.maxY
      ) {
        continue;
      }
      const pt = worldToScreen(camera, viewport, node.x, node.y);
      const sr = dotScreenRadius(node.r, camera.zoom);
      const isSelected = i === vis.activeEdgeNodeIndex && hoveredKey === null;
      const isHovered = hoveredKey !== null && node.key === hoveredKey;
      const isHighlighted = vis.mapHighlighted[i] === 1;
      const isDimmed = vis.mapDimmed[i] === 1;
      const isSuperseded = node.status === "superseded";
      const isUnlinked = node.degree === 0;

      let nodeAlpha = isUnlinked && !isHighlighted && !isSelected && !isHovered ? 0.78 : 1;
      if (isDimmed) {
        nodeAlpha =
          hoveredKey !== null
            ? nodeAlpha * (1 - 0.85 * hoverFadeMix) + 0.15 * hoverFadeMix * (isUnlinked ? 0.85 : 1)
            : 0.16;
      }

      ctx.save();
      ctx.globalAlpha = contentAlpha * nodeAlpha;

      ctx.beginPath();
      ctx.arc(pt.x, pt.y, sr, 0, Math.PI * 2);
      if (isSuperseded) {
        // Replaced notes stay hollow with a dashed outline.
        ctx.fillStyle = palette.bg;
        ctx.fill();
        ctx.lineWidth = isSelected || isHovered ? 1.75 : 1.3;
        ctx.strokeStyle = isSelected ? palette.accent : isHovered || isHighlighted ? palette.fg : palette.fg3;
        ctx.setLineDash([3, 2.5]);
        ctx.stroke();
      } else {
        ctx.fillStyle = isSelected
          ? palette.accent
          : isUnlinked && !isHovered && !isHighlighted
            ? palette.fg3
            : palette.fg;
        ctx.fill();
      }

      if (isSelected || isHovered || (vis.searchMatches.length > 0 && isHighlighted)) {
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, sr + 3.2, 0, Math.PI * 2);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = palette.accent;
        ctx.stroke();
      }
      ctx.restore();
      drawnNodes += 1;
    }

    // 5. Topic titles (16 px semibold + count on its own 12 px --fg-3 line below,
    //    centred above each topic; zero overlap with dots or other titles).
    topicHitTargets = [];
    const headerCandidates: Array<{
      slug: string;
      name: string;
      countText: string;
      baseCenterX: number;
      baseTitleY: number;
      bottomY: number;
      blockW: number;
      matched: boolean;
      dimmed: boolean;
      activeCount: number;
    }> = [];

    for (let i = 0; i < layout.topics.length; i += 1) {
      const topic = layout.topics[i];
      if (
        topic.x + topic.radius < worldBox.minX ||
        topic.x - topic.radius > worldBox.maxX ||
        topic.y + topic.radius < worldBox.minY ||
        topic.y - topic.radius - 104 > worldBox.maxY
      ) {
        continue;
      }
      let hasVisible = false;
      let anyStrong = false;
      for (let n = 0; n < layout.nodes.length; n += 1) {
        if (layout.nodes[n].topicSlug !== topic.slug) continue;
        if (!vis.mapHidden[n]) {
          hasVisible = true;
          if (!vis.mapDimmed[n]) anyStrong = true;
        }
      }
      if (!hasVisible) continue;

      const topPt = worldToScreen(camera, viewport, topic.x, topic.topY);
      const bottomPt = worldToScreen(camera, viewport, topic.x, topic.bottomY);
      const centerPt = worldToScreen(camera, viewport, topic.x, topic.y);
      const screenR = topic.radius * camera.zoom;
      const topicMatched = vis.matchedTopicSlugs.has(topic.slug);
      const topicDimmed = !anyStrong && !topicMatched;

      const countText = i18n.t(
        topic.activeCount === 1 ? "constellation.topic.notes.one" : "constellation.topic.notes.other",
        { count: i18n.formatNumber(topic.activeCount) },
      );
      ctx.font = `600 16px ${palette.font}`;
      const nameW = measureCached(ctx, topic.name);
      ctx.font = `400 12px ${palette.font}`;
      const countW = measureCached(ctx, countText);
      const blockW = Math.max(nameW, countW);
      const baseCenterX = Math.max(8 + blockW / 2, Math.min(vw - 8 - blockW / 2, centerPt.x));

      const baseCountY = topPt.y - 9;
      const rawTitleY = baseCountY - 15;
      const zoomedInsideTopic = screenR > vh * 0.45 && rawTitleY < 16 && centerPt.y + screenR > 64;
      const baseTitleY = zoomedInsideTopic ? 16 : rawTitleY;

      if (baseTitleY >= -24 && baseTitleY <= vh + 24) {
        headerCandidates.push({
          slug: topic.slug,
          name: topic.name,
          countText,
          baseCenterX,
          baseTitleY,
          bottomY: bottomPt.y,
          blockW,
          matched: topicMatched,
          dimmed: topicDimmed,
          activeCount: topic.activeCount,
        });
      }
    }

    headerCandidates.sort(
      (a, b) =>
        (b.matched ? 1 : 0) - (a.matched ? 1 : 0) ||
        (a.dimmed ? 1 : 0) - (b.dimmed ? 1 : 0) ||
        b.activeCount - a.activeCount,
    );
    const makeHeaderBox = (cx: number, ty: number, cy: number, blockW: number): ScreenBox => ({
      x1: cx - blockW / 2 - 4,
      y1: ty - 8,
      x2: cx + blockW / 2 + 4,
      y2: cy + 6,
    });
    const nudgeOffsets: ReadonlyArray<[number, number]> = [
      [0, 0],
      [0, -5],
      [0, -10],
      [-16, 0],
      [16, 0],
      [-16, -6],
      [16, -6],
      [-28, 0],
      [28, 0],
      [-28, -8],
      [28, -8],
      [-40, 0],
      [40, 0],
      [-40, -10],
      [40, -10],
      [0, -16],
      [-52, 0],
      [52, 0],
      [0, 6],
    ];

    let drawnTopicTitles = 0;
    for (let i = 0; i < headerCandidates.length; i += 1) {
      const h = headerCandidates[i];
      let chosenX = h.baseCenterX;
      let chosenTitleY = Math.max(11, h.baseTitleY);
      let chosenCountY = chosenTitleY + 15;
      let chosenBox: ScreenBox | null = null;

      // Try clean positions above the topic first (zero overlap with dots or other titles).
      for (let oi = 0; oi < nudgeOffsets.length; oi += 1) {
        const [dx, dy] = nudgeOffsets[oi];
        const cx = Math.max(8 + h.blockW / 2, Math.min(vw - 8 - h.blockW / 2, h.baseCenterX + dx));
        const ty = Math.max(11, h.baseTitleY + dy);
        const cy = ty + 15;
        const box = makeHeaderBox(cx, ty, cy, h.blockW);
        if (box.y1 < 2 || box.y2 > vh - 2) continue;
        if (reservedBoxes.some((b) => boxesIntersect(box, b))) continue;
        if (visibleDotBoxes.some((db) => boxesIntersect(box, db))) continue;
        chosenX = cx;
        chosenTitleY = ty;
        chosenCountY = cy;
        chosenBox = box;
        break;
      }

      // Fallback below the topic if upper space is boxed in on a tight laptop viewport.
      if (!chosenBox) {
        const belowTy = h.bottomY + 14;
        const belowCy = belowTy + 15;
        for (const dx of [0, -20, 20, -36, 36]) {
          const cx = Math.max(8 + h.blockW / 2, Math.min(vw - 8 - h.blockW / 2, h.baseCenterX + dx));
          const box = makeHeaderBox(cx, belowTy, belowCy, h.blockW);
          if (box.y1 < 2 || box.y2 > vh - 2) continue;
          if (reservedBoxes.some((b) => boxesIntersect(box, b))) continue;
          if (visibleDotBoxes.some((db) => boxesIntersect(box, db))) continue;
          chosenX = cx;
          chosenTitleY = belowTy;
          chosenCountY = belowCy;
          chosenBox = box;
          break;
        }
      }

      if (!chosenBox) continue;
      const titleAlpha = h.dimmed
        ? hoveredKey !== null
          ? 1 - 0.8 * hoverFadeMix
          : 0.25
        : 0.96;

      ctx.save();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineJoin = "round";

      ctx.globalAlpha = contentAlpha * titleAlpha;
      ctx.font = `600 16px ${palette.font}`;
      ctx.strokeStyle = palette.bg;
      ctx.lineWidth = 4;
      ctx.strokeText(h.name, chosenX, chosenTitleY);
      ctx.fillStyle = h.matched ? palette.accent : palette.fg;
      ctx.fillText(h.name, chosenX, chosenTitleY);

      ctx.font = `400 12px ${palette.font}`;
      ctx.lineWidth = 3;
      ctx.strokeText(h.countText, chosenX, chosenCountY);
      ctx.fillStyle = palette.fg3;
      ctx.fillText(h.countText, chosenX, chosenCountY);
      ctx.restore();

      topicHitTargets.push({ slug: h.slug, box: chosenBox });
      reservedBoxes.push(chosenBox);
      drawnTopicTitles += 1;
    }

    // 6. Note titles (none on far view; fade in on zoom; 13 px centred under dot first;
    //    hovered/selected note ALWAYS shows its full wrapped title; faded dots never block).
    ctx.font = `500 13px ${palette.font}`;
    const placed = placeLabels(
      layout,
      camera,
      viewport,
      vis,
      (text) => measureCached(ctx, text),
      {
        maxLabels: moving ? 60 : 180,
        fontSizePx: 13,
        fitZoom: ambientBaseZoom,
        reservedBoxes,
      },
    );

    ctx.save();
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    for (let i = 0; i < placed.length; i += 1) {
      const label = placed[i];
      if (label.alpha <= 0.01) continue;
      ctx.font = label.priority === 0 ? `600 13px ${palette.font}` : `500 13px ${palette.font}`;
      ctx.textAlign = label.align;

      // Crisp background pill when a primary hovered/selected label sits over dense stars.
      if (label.priority === 0 && label.forced) {
        ctx.save();
        ctx.globalAlpha = contentAlpha * 0.92;
        ctx.fillStyle = palette.bg;
        ctx.fillRect(
          label.box.x1,
          label.box.y1,
          label.box.x2 - label.box.x1,
          label.box.y2 - label.box.y1,
        );
        ctx.restore();
      }

      ctx.globalAlpha = contentAlpha * label.alpha;
      ctx.strokeStyle = palette.bg;
      ctx.lineWidth = label.priority === 0 ? 4.5 : 3.5;
      ctx.fillStyle = label.priority === 0 ? palette.fg : palette.fg2;
      for (let li = 0; li < label.lines.length; li += 1) {
        const ly = label.y + li * label.lineHeight;
        ctx.strokeText(label.lines[li], label.x, ly);
        ctx.fillText(label.lines[li], label.x, ly);
      }
    }
    ctx.restore();

    ctx.restore();

    drawCount += 1;
    lastDrawMs = nowMs() - started;
    lastEdgeCount = drawnEdges;
    lastLabelCount = placed.length;
    lastNodeCount = drawnNodes;
    lastTopicTitleCount = drawnTopicTitles;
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

    if (event.pointerType === "mouse" && event.buttons === 0 && pickIndex && visibility) {
      const hit = pickNodeAtScreen(pickIndex, layout, camera, viewport, pt.x, pt.y, visibility.mapHidden);
      const nextKey = hit ? hit.key : null;
      const overTopic = !hit && pickTopicAtScreen(topicHitTargets, pt.x, pt.y) !== null;
      canvas.style.cursor = hit || overTopic ? "pointer" : "grab";
      if (nextKey !== hoveredKey) {
        hoveredKey = nextKey;
        startHoverFade(hoveredKey !== null ? 1 : 0);
        deps.onHoverChange?.(hoveredKey);
        scheduleFrame();
      }
    }
  };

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
      const hit = pickNodeAtScreen(pickIndex, layout, camera, viewport, pt.x, pt.y, visibility.mapHidden);
      if (hit) {
        deps.onSelectNode(hit, canvas);
        return;
      }
      const topicSlug = pickTopicAtScreen(topicHitTargets, pt.x, pt.y);
      if (topicSlug) {
        deps.onSelectTopic(topicSlug);
      }
    }
  };

  const onPointerUp = (event: PointerEvent): void => finishPointer(event, true);
  const onPointerCancel = (event: PointerEvent): void => finishPointer(event, false);
  const onPointerLeave = (): void => {
    if (destroyed) return;
    if (hoveredKey !== null) {
      hoveredKey = null;
      startHoverFade(0);
      deps.onHoverChange?.(null);
      scheduleFrame();
    }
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
      if (syncCanvasSize(true)) scheduleFrame();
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
    if (syncCanvasSize(true)) scheduleFrame();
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
    const pad = topic.radius + 36;
    const target = fitBounds(
      {
        minX: topic.x - pad,
        minY: Math.min(topic.y - pad, topic.topY - 60),
        maxX: topic.x + pad,
        maxY: topic.y + pad,
      },
      viewport,
      limits,
      FIT_PADDING,
    );
    moveCameraTo(target, instant);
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
    if (!layout) return;
    const node = layout.nodeByKey.get(key);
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
    glowSpriteColor = "";
    textWidthCache.clear();
    invalidateEdgeLayer();
    scheduleFrame();
  }

  function refreshLabels(): void {
    hint.textContent = i18n.t("constellation.map.hint");
    canvas.setAttribute("aria-label", i18n.t("constellation.map.label"));
    legend.textContent = i18n.t("constellation.legend");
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
      pickIndex = createPickIndex(nextLayout);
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
      isRestingComplete: !moving && edgeLayerDone && anim === null && hoverFadeAnim === null && introAnim === null,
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
      if (glowSprite) {
        glowSprite.width = 0;
        glowSprite.height = 0;
      }
      glowSprite = null;
      glowSpriteColor = "";
      textWidthCache.clear();
      topicHitTargets = [];
      layout = null;
      pickIndex = null;
      visibility = null;
      wrap.remove();
    },
  };
}
