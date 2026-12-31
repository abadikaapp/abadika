import type { Ui2I18nController } from "../../i18n/index.js";
import { createUi2Button } from "../../ui-kit/index.js";
import { relLabel } from "../labels.js";
import {
  camerasClose,
  computeZoomLimits,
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
import type { Bounds, LayoutEdge, LayoutNode, MapLayout } from "./layout.js";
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
const KEY_PAN_PX = 84;
const KEY_ZOOM_STEP = 1.25;
const FALLBACK_WIDTH = 960;
const FALLBACK_HEIGHT = 600;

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

  const controls = doc.createElement("div");
  controls.className = "ui2-constellation-map-controls";
  const zoomInBtn = createUi2Button(doc, {
    label: "+",
    ariaLabel: i18n.t("constellation.controls.zoomIn"),
    size: "sm",
    variant: "secondary",
    onClick: () => zoomBy(KEY_ZOOM_STEP),
  });
  zoomInBtn.dataset.ui2MapControl = "zoom-in";
  const zoomOutBtn = createUi2Button(doc, {
    label: "−",
    ariaLabel: i18n.t("constellation.controls.zoomOut"),
    size: "sm",
    variant: "secondary",
    onClick: () => zoomBy(1 / KEY_ZOOM_STEP),
  });
  zoomOutBtn.dataset.ui2MapControl = "zoom-out";
  const fitBtn = createUi2Button(doc, {
    label: i18n.t("constellation.controls.fitAll"),
    size: "sm",
    variant: "secondary",
    onClick: () => fitAll(),
  });
  fitBtn.dataset.ui2MapControl = "fit-all";
  controls.append(zoomInBtn, zoomOutBtn, fitBtn);
  wrap.append(hint, canvas, controls);

  let destroyed = false;
  let layout: MapLayout | null = null;
  let pickIndex: PickIndex | null = null;
  let visibility: VisibilityState | null = null;
  let viewport: Viewport = { width: FALLBACK_WIDTH, height: FALLBACK_HEIGHT };
  let dpr = 1;
  let limits: ZoomLimits = { minZoom: 0.05, maxZoom: 4 };
  let camera: CameraState = { x: 0, y: 0, zoom: 1 };
  let topicHitTargets: TopicHitTarget[] = [];
  let hoveredKey: string | null = null;
  let palette: ThemePalette = readPalette();
  const textWidthCache = new Map<string, number>();

  // Dirty-driven render scheduling (never an idle loop).
  let rafId: number | null = null;
  let restTimer: ReturnType<typeof setTimeout> | null = null;
  let moving = false;
  let anim: { from: CameraState; to: CameraState; startMs: number; durationMs: number } | null = null;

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
    return {
      bg: read("--sunken"),
      surface: read("--surface"),
      fg: read("--fg"),
      fg2: read("--fg-2"),
      fg3: read("--fg-3"),
      line: read("--line"),
      lineStrong: read("--line-strong"),
      accent: read("--accent"),
      font: read("--font") || "sans-serif",
    };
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

  function syncCanvasSize(): boolean {
    const rect = wrap.getBoundingClientRect?.();
    const width = Math.max(1, Math.round(rect && rect.width > 0 ? rect.width : viewport.width || FALLBACK_WIDTH));
    const height = Math.max(1, Math.round(rect && rect.height > 0 ? rect.height : viewport.height || FALLBACK_HEIGHT));
    const nextDpr = Math.max(1, Math.min(3, win?.devicePixelRatio ?? 1));
    const changed = width !== viewport.width || height !== viewport.height || nextDpr !== dpr;
    viewport = { width, height };
    dpr = nextDpr;
    const backingW = Math.round(width * dpr);
    const backingH = Math.round(height * dpr);
    if (canvas.width !== backingW || canvas.height !== backingH) {
      canvas.width = backingW;
      canvas.height = backingH;
    }
    if (changed && layout) {
      limits = computeZoomLimits(layout.bounds, viewport);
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
    if (deps.getContext) return null; // jsdom test mode draws directly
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
    const dimmed = vis.mapDimmed[edge.fromIndex] || vis.mapDimmed[edge.toIndex];
    ctx.globalAlpha = dimmed ? 0.14 : 0.48;
    ctx.setLineDash(edge.rel === "supersedes" ? [4, 4] : []);
    // Decision 13: each link is its own stroke, 1 device pixel wide.
    ctx.beginPath();
    ctx.moveTo(pa.x, pa.y);
    ctx.lineTo(pb.x, pb.y);
    ctx.stroke();
    return true;
  }

  function drawActiveEdge(
    ctx: CanvasRenderingContext2D,
    edge: LayoutEdge,
    nodes: readonly LayoutNode[],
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
    const ra = Math.max(2.5, a.r * camera.zoom);
    const rb = Math.max(2.5, b.r * camera.zoom);
    const startPad = Math.min(ra + 2, dist * 0.35);
    const endPad = Math.min(rb + 5, dist * 0.4);
    const x1 = pa.x + ux * startPad;
    const y1 = pa.y + uy * startPad;
    const x2 = pb.x - ux * endPad;
    const y2 = pb.y - uy * endPad;

    ctx.save();
    ctx.strokeStyle = palette.accent;
    ctx.fillStyle = palette.accent;
    ctx.lineWidth = 1.75;
    ctx.globalAlpha = 0.95;
    ctx.setLineDash(edge.rel === "supersedes" ? [5, 4] : []);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Arrowhead pointing to target note.
    const arrowLen = 7;
    const arrowHalfW = 3.5;
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - ux * arrowLen - uy * arrowHalfW, y2 - uy * arrowLen + ux * arrowHalfW);
    ctx.lineTo(x2 - ux * arrowLen + uy * arrowHalfW, y2 - uy * arrowLen - ux * arrowHalfW);
    ctx.closePath();
    ctx.fill();

    // Relation name along the active link when long enough to read.
    if (dist >= 44) {
      const label = relLabel(i18n.t, edge.rel, true);
      const midX = (x1 + x2) / 2 - uy * 10;
      const midY = (y1 + y2) / 2 + ux * 10;
      ctx.font = `500 12px ${palette.font}`;
      const labelW = measureCached(ctx, label);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.strokeStyle = palette.bg;
      ctx.lineWidth = 3.5;
      ctx.lineJoin = "round";
      ctx.strokeText(label, midX, midY);
      ctx.fillStyle = palette.fg;
      ctx.fillText(label, midX, midY);
      ctx.restore();
      return {
        x1: midX - labelW / 2 - 4,
        y1: midY - 9,
        x2: midX + labelW / 2 + 4,
        y2: midY + 9,
      };
    }
    ctx.restore();
    return null;
  }

  function measureCached(ctx: CanvasRenderingContext2D, text: string): number {
    const cached = textWidthCache.get(text);
    if (cached !== undefined) return cached;
    const w = ctx.measureText(text).width;
    if (textWidthCache.size > 4000) textWidthCache.clear();
    textWidthCache.set(text, w);
    return w;
  }

  function tickFrame(): void {
    if (destroyed) return;
    if (anim) {
      const t = (nowMs() - anim.startMs) / anim.durationMs;
      if (t >= 1) {
        camera = { ...anim.to };
        anim = null;
        moving = false;
        invalidateEdgeLayer();
      } else {
        camera = lerpCamera(anim.from, anim.to, t);
        scheduleFrame();
      }
    }
    draw();
  }

  function draw(): void {
    if (destroyed || !layout || !visibility) return;
    const started = nowMs();
    if (!palette.bg) palette = readPalette();
    syncCanvasSize();
    const ctx = getCtx();
    if (!ctx) return;

    const vw = viewport.width;
    const vh = viewport.height;
    const vis = visibility;
    const worldBox = visibleWorldBounds(camera, viewport, 60);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, vw, vh);

    // 1. Topic regions & headers (non-overlapping; prioritized by matched, then active count).
    topicHitTargets = [];
    const reservedBoxes: ScreenBox[] = [
      // Keep note and topic labels clear of the bottom-right zoom controls.
      { x1: Math.max(0, vw - 176), y1: Math.max(0, vh - 58), x2: vw, y2: vh },
    ];
    const headerCandidates: Array<{
      slug: string;
      text: string;
      x: number;
      y: number;
      box: ScreenBox;
      matched: boolean;
      dimmed: boolean;
      activeCount: number;
    }> = [];
    ctx.lineWidth = 1;
    for (let i = 0; i < layout.topics.length; i += 1) {
      const topic = layout.topics[i];
      if (
        topic.x + topic.radius < worldBox.minX ||
        topic.x - topic.radius > worldBox.maxX ||
        topic.y + topic.radius < worldBox.minY ||
        topic.y - topic.radius > worldBox.maxY
      ) {
        continue;
      }
      // Hide topic circle when all its notes are hidden (e.g. Focus or kind filter).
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

      const center = worldToScreen(camera, viewport, topic.x, topic.y);
      const screenR = topic.radius * camera.zoom;
      const topicMatched = vis.matchedTopicSlugs.has(topic.slug);
      const topicDimmed = !anyStrong && !topicMatched;

      ctx.save();
      ctx.beginPath();
      ctx.arc(center.x, center.y, Math.max(12, screenR), 0, Math.PI * 2);
      ctx.strokeStyle = topicMatched ? palette.accent : palette.line;
      ctx.globalAlpha = topicDimmed ? 0.25 : 0.85;
      ctx.lineWidth = topicMatched ? 1.5 : 1;
      ctx.stroke();
      ctx.restore();

      const headerText = `${topic.name} · ${i18n.formatNumber(topic.activeCount)}`;
      ctx.font = `600 13px ${palette.font}`;
      const headerW = measureCached(ctx, headerText);
      const headerX = Math.max(10 + headerW / 2, Math.min(vw - 10 - headerW / 2, center.x));
      const rawHeaderY = center.y - screenR - 14;
      // Only pin the header inside the top edge when zoomed inside a large topic;
      // at far zoom keep the label above its circle so it never sits over dots.
      const zoomedInsideTopic = screenR > vh * 0.45 && rawHeaderY < 18 && center.y + screenR > 48;
      const headerY = zoomedInsideTopic ? 18 : rawHeaderY;
      if (headerY >= 12 && headerY <= vh - 12) {
        const headerBox: ScreenBox = {
          x1: headerX - headerW / 2 - 6,
          y1: headerY - 10,
          x2: headerX + headerW / 2 + 6,
          y2: headerY + 10,
        };
        headerCandidates.push({
          slug: topic.slug,
          text: headerText,
          x: headerX,
          y: headerY,
          box: headerBox,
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
    for (let i = 0; i < headerCandidates.length; i += 1) {
      const h = headerCandidates[i];
      if (reservedBoxes.some((b) => boxesIntersect(h.box, b))) continue;
      ctx.save();
      ctx.font = `600 13px ${palette.font}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.globalAlpha = h.dimmed ? 0.35 : 0.95;
      ctx.strokeStyle = palette.bg;
      ctx.lineWidth = 4;
      ctx.lineJoin = "round";
      ctx.strokeText(h.text, h.x, h.y);
      ctx.fillStyle = h.matched ? palette.accent : palette.fg;
      ctx.fillText(h.text, h.x, h.y);
      ctx.restore();
      topicHitTargets.push({ slug: h.slug, box: h.box });
      reservedBoxes.push(h.box);
    }

    // 2. Base edges (1 device pixel per stroke; capped at 2,000 while moving or hovering >2,000).
    let drawnEdges = 0;
    const totalEdges = layout.edges.length;
    const useLargeRestCache = !moving && hoveredKey === null && totalEdges > MAX_MOVING_EDGES;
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
          layerCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
          layerCtx.strokeStyle = palette.lineStrong;
          layerCtx.lineWidth = 1 / dpr;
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
        ctx.globalAlpha = 1;
        ctx.drawImage(edgeLayerCanvas, 0, 0, vw, vh);
        ctx.restore();
      } else {
        // Fallback when offscreen canvas is unavailable (jsdom).
        ctx.save();
        ctx.strokeStyle = palette.lineStrong;
        ctx.lineWidth = 1 / dpr;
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
      ctx.strokeStyle = palette.lineStrong;
      ctx.lineWidth = 1 / dpr;
      const drawnIndices = new Set<number>();

      // Decision 13 priority 1: links of focused/selected/hovered note first.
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
      // Decision 13 priority 2: remaining edges in pre-sorted maxDegree DESC, key ASC order.
      for (let i = 0; i < totalEdges && drawnEdges < cap; i += 1) {
        if (drawnIndices.has(i) || activeEdgeSet.has(i)) continue;
        if (drawSingleBaseEdge(ctx, layout.edges[i], layout.nodes, vis, worldBox)) {
          drawnEdges += 1;
        }
      }
      ctx.restore();
    }

    // 3. Active edges (arrows + relation labels on hovered or selected note).
    if (activeEdgeSet.size > 0) {
      for (const ei of activeEdgeSet) {
        const edge = layout.edges[ei];
        if (vis.mapHidden[edge.fromIndex] || vis.mapHidden[edge.toIndex]) continue;
        const relBox = drawActiveEdge(ctx, edge, layout.nodes);
        if (relBox) reservedBoxes.push(relBox);
        drawnEdges += 1;
      }
    }

    // 4. Nodes.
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
      const sr = Math.max(2.5, node.r * camera.zoom);
      const isSelected = i === vis.activeEdgeNodeIndex && hoveredKey === null;
      const isHovered = hoveredKey !== null && node.key === hoveredKey;
      const isHighlighted = vis.mapHighlighted[i] === 1;
      const isDimmed = vis.mapDimmed[i] === 1;
      const isSuperseded = node.status === "superseded";

      ctx.save();
      if (isDimmed) {
        ctx.globalAlpha = 0.22;
      } else if (node.degree === 0 && !isHighlighted && !isSelected && !isHovered) {
        // Section 4: notes without links are drawn fainter, never hidden.
        ctx.globalAlpha = 0.55;
      } else {
        ctx.globalAlpha = 1;
      }

      ctx.beginPath();
      ctx.arc(pt.x, pt.y, sr, 0, Math.PI * 2);
      ctx.fillStyle = isSelected ? palette.accent : palette.surface;
      ctx.fill();

      ctx.lineWidth = isSelected || isHovered ? 2 : 1.5;
      ctx.strokeStyle = isSelected
        ? palette.accent
        : isHovered || isHighlighted
          ? palette.fg
          : isSuperseded
            ? palette.fg3
            : palette.fg2;
      // Section 4: replaced notes keep their dashed outline.
      ctx.setLineDash(isSuperseded ? [3, 2.5] : []);
      ctx.stroke();

      if (isSelected || isHovered || (vis.searchMatches.length > 0 && isHighlighted)) {
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, sr + 3, 0, Math.PI * 2);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = palette.accent;
        ctx.stroke();
      }
      ctx.restore();
      drawnNodes += 1;
    }

    // 5. Note title labels (never overlap each other, topic headers, or dots).
    ctx.font = `500 12px ${palette.font}`;
    const placed = placeLabels(
      layout,
      camera,
      viewport,
      vis,
      (text) => measureCached(ctx, text),
      {
        maxLabels: moving ? 60 : 180,
        fontSizePx: 12,
        reservedBoxes,
      },
    );

    ctx.save();
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    for (let i = 0; i < placed.length; i += 1) {
      const label = placed[i];
      ctx.font = label.priority === 0 ? `600 12px ${palette.font}` : `500 12px ${palette.font}`;
      ctx.globalAlpha = label.priority <= 1 ? 1 : 0.92;
      ctx.strokeStyle = palette.bg;
      ctx.lineWidth = 3.5;
      ctx.strokeText(label.text, label.x, label.y);
      ctx.fillStyle = label.priority === 0 ? palette.fg : palette.fg2;
      ctx.fillText(label.text, label.x, label.y);
    }
    ctx.restore();

    drawCount += 1;
    lastDrawMs = nowMs() - started;
    lastEdgeCount = drawnEdges;
    lastLabelCount = placed.length;
    lastNodeCount = drawnNodes;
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
    // Wheel zooms only while pointer is over the map.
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

    // Mouse hover without button pressed.
    if (event.pointerType === "mouse" && event.buttons === 0 && pickIndex && visibility) {
      const hit = pickNodeAtScreen(pickIndex, layout, camera, viewport, pt.x, pt.y, visibility.mapHidden);
      const nextKey = hit ? hit.key : null;
      const overTopic = !hit && pickTopicAtScreen(topicHitTargets, pt.x, pt.y) !== null;
      canvas.style.cursor = hit || overTopic ? "pointer" : "grab";
      if (nextKey !== hoveredKey) {
        hoveredKey = nextKey;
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

  // Observe container resize without resetting camera.
  let resizeObserver: ResizeObserver | null = null;
  if (win && typeof win.ResizeObserver === "function") {
    resizeObserver = new win.ResizeObserver(() => {
      if (destroyed) return;
      if (syncCanvasSize()) scheduleFrame();
    });
    resizeObserver.observe(wrap);
  }
  const onWindowResize = (): void => {
    if (destroyed) return;
    if (syncCanvasSize()) scheduleFrame();
  };
  win?.addEventListener("resize", onWindowResize);

  // Re-read CSS tokens on theme changes (data-theme attribute or OS preference).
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
    syncCanvasSize();
    limits = computeZoomLimits(layout.bounds, viewport);
    moveCameraTo(fitBounds(layout.bounds, viewport, limits), instant);
  }

  function focusOnTopic(slug: string, instant = false): void {
    if (!layout) return;
    const topic = layout.topicBySlug.get(slug);
    if (!topic) return;
    syncCanvasSize();
    const pad = topic.radius + 40;
    const target = fitBounds(
      { minX: topic.x - pad, minY: topic.y - pad, maxX: topic.x + pad, maxY: topic.y + pad },
      viewport,
      limits,
    );
    moveCameraTo(target, instant);
  }

  function focusOnNode(key: string, instant = false): void {
    if (!layout) return;
    const node = layout.nodeByKey.get(key);
    if (!node) return;
    syncCanvasSize();
    const targetZoom = Math.max(camera.zoom, Math.min(limits.maxZoom, 1.35));
    moveCameraTo({ x: node.x, y: node.y, zoom: targetZoom }, instant);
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
    syncCanvasSize();
    const pad = count === 1 ? 120 : 48;
    const target = fitBounds(
      { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad },
      viewport,
      limits,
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
    textWidthCache.clear();
    invalidateEdgeLayer();
    scheduleFrame();
  }

  function refreshLabels(): void {
    hint.textContent = i18n.t("constellation.map.hint");
    canvas.setAttribute("aria-label", i18n.t("constellation.map.label"));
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
      palette = readPalette();
      syncCanvasSize();
      limits = computeZoomLimits(nextLayout.bounds, viewport);
      invalidateEdgeLayer();
      if (!options?.preserveCamera) {
        camera = fitBounds(nextLayout.bounds, viewport, limits);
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
      isRestingComplete: !moving && edgeLayerDone,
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
      // Decision 12: Lock must destroy the canvas backing store, graph, and label cache.
      canvas.width = 0;
      canvas.height = 0;
      if (edgeLayerCanvas) {
        edgeLayerCanvas.width = 0;
        edgeLayerCanvas.height = 0;
      }
      edgeLayerCanvas = null;
      edgeLayerCtx = null;
      textWidthCache.clear();
      topicHitTargets = [];
      layout = null;
      pickIndex = null;
      visibility = null;
      wrap.remove();
    },
  };
}
