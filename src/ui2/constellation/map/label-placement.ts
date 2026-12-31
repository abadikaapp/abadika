import { worldToScreen, type CameraState, type Viewport } from "./camera.js";
import type { MapLayout } from "./layout.js";
import type { VisibilityState } from "./visibility.js";

export interface ScreenBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface PlacedLabel {
  nodeIndex: number;
  text: string;
  /** Baseline-left X coordinate for fillText with textAlign="left". */
  x: number;
  /** Vertical middle Y coordinate for fillText with textBaseline="middle". */
  y: number;
  box: ScreenBox;
  priority: number;
}

export interface LabelPlacementOptions {
  maxLabels?: number;
  fontSizePx?: number;
  dotPadPx?: number;
  labelPadPx?: number;
  reservedBoxes?: readonly ScreenBox[];
}

const GRID_CELL_PX = 48;

export function boxesIntersect(a: ScreenBox, b: ScreenBox): boolean {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
}

class ScreenBoxGrid {
  private readonly cells = new Map<number, ScreenBox[]>();

  private key(cx: number, cy: number): number {
    return (cx + 1024) * 4096 + (cy + 1024);
  }

  insert(box: ScreenBox): void {
    const x1 = Math.floor(box.x1 / GRID_CELL_PX);
    const x2 = Math.floor(box.x2 / GRID_CELL_PX);
    const y1 = Math.floor(box.y1 / GRID_CELL_PX);
    const y2 = Math.floor(box.y2 / GRID_CELL_PX);
    for (let cx = x1; cx <= x2; cx += 1) {
      for (let cy = y1; cy <= y2; cy += 1) {
        const k = this.key(cx, cy);
        let list = this.cells.get(k);
        if (!list) {
          list = [];
          this.cells.set(k, list);
        }
        list.push(box);
      }
    }
  }

  intersectsAny(box: ScreenBox): boolean {
    const x1 = Math.floor(box.x1 / GRID_CELL_PX);
    const x2 = Math.floor(box.x2 / GRID_CELL_PX);
    const y1 = Math.floor(box.y1 / GRID_CELL_PX);
    const y2 = Math.floor(box.y2 / GRID_CELL_PX);
    for (let cx = x1; cx <= x2; cx += 1) {
      for (let cy = y1; cy <= y2; cy += 1) {
        const list = this.cells.get(this.key(cx, cy));
        if (!list) continue;
        for (let i = 0; i < list.length; i += 1) {
          if (boxesIntersect(box, list[i])) return true;
        }
      }
    }
    return false;
  }
}

export function truncateTitle(title: string, maxChars: number): string {
  const flat = title.replace(/\s+/g, " ").trim();
  if (flat.length <= maxChars) return flat;
  return `${flat.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/**
 * Place non-overlapping note titles that never collide with each other,
 * reserved topic headers, or any visible on-screen note dot.
 */
export function placeLabels(
  layout: MapLayout,
  camera: CameraState,
  viewport: Viewport,
  visibility: VisibilityState,
  measureText: (text: string) => number,
  options: LabelPlacementOptions = {},
): PlacedLabel[] {
  const fontSize = options.fontSizePx ?? 12;
  const dotPad = options.dotPadPx ?? 3;
  const labelPad = options.labelPadPx ?? 4;
  const maxLabels = options.maxLabels ?? 180;
  const vw = viewport.width;
  const vh = viewport.height;
  if (vw <= 0 || vh <= 0 || layout.nodes.length === 0) return [];

  const dotGrid = new ScreenBoxGrid();
  const labelGrid = new ScreenBoxGrid();
  if (options.reservedBoxes) {
    for (const box of options.reservedBoxes) {
      labelGrid.insert(box);
    }
  }

  interface Candidate {
    nodeIndex: number;
    sx: number;
    sy: number;
    sr: number;
    priority: number;
    degree: number;
    key: string;
  }

  const candidates: Candidate[] = [];
  const margin = 120;

  for (let i = 0; i < layout.nodes.length; i += 1) {
    if (visibility.mapHidden[i]) continue;
    const node = layout.nodes[i];
    const pt = worldToScreen(camera, viewport, node.x, node.y);
    const sr = Math.max(2.5, node.r * camera.zoom);
    if (
      pt.x + sr < -margin ||
      pt.x - sr > vw + margin ||
      pt.y + sr < -margin ||
      pt.y - sr > vh + margin
    ) {
      continue;
    }

    // Every visible dot occupies space in dotGrid so no label can cover it.
    dotGrid.insert({
      x1: pt.x - sr - dotPad,
      y1: pt.y - sr - dotPad,
      x2: pt.x + sr + dotPad,
      y2: pt.y + sr + dotPad,
    });

    // Skip candidates whose center is outside the viewport.
    if (pt.x < 4 || pt.x > vw - 4 || pt.y < 4 || pt.y > vh - 4) continue;

    let priority = 2;
    if (i === visibility.activeEdgeNodeIndex || i === visibility.focusRootIndex) {
      priority = 0;
    } else if (visibility.mapHighlighted[i]) {
      priority = 1;
    } else if (visibility.mapDimmed[i]) {
      // Dimmed notes do not compete for labels while a filter/hover is active.
      continue;
    }

    candidates.push({
      nodeIndex: i,
      sx: pt.x,
      sy: pt.y,
      sr,
      priority,
      degree: node.degree,
      key: node.key,
    });
  }

  candidates.sort(
    (a, b) =>
      a.priority - b.priority ||
      b.degree - a.degree ||
      (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );

  // Longer titles allowed as the user zooms closer.
  const maxChars = camera.zoom >= 1.2 ? 32 : camera.zoom >= 0.6 ? 26 : 20;
  const lineH = fontSize + 4;
  const placed: PlacedLabel[] = [];

  for (let i = 0; i < candidates.length && placed.length < maxLabels; i += 1) {
    const c = candidates[i];
    const node = layout.nodes[c.nodeIndex];
    const text = truncateTitle(node.title, maxChars);
    if (!text) continue;
    const width = Math.max(8, measureText(text));
    const gap = c.sr + dotPad + 3;

    // Four candidate placements around the dot: right, below, above, left.
    const tries: Array<{ x: number; y: number; box: ScreenBox }> = [
      {
        x: c.sx + gap,
        y: c.sy,
        box: {
          x1: c.sx + gap - labelPad,
          y1: c.sy - lineH / 2 - labelPad / 2,
          x2: c.sx + gap + width + labelPad,
          y2: c.sy + lineH / 2 + labelPad / 2,
        },
      },
      {
        x: c.sx - width / 2,
        y: c.sy + gap + lineH / 2,
        box: {
          x1: c.sx - width / 2 - labelPad,
          y1: c.sy + gap - labelPad / 2,
          x2: c.sx + width / 2 + labelPad,
          y2: c.sy + gap + lineH + labelPad / 2,
        },
      },
      {
        x: c.sx - width / 2,
        y: c.sy - gap - lineH / 2,
        box: {
          x1: c.sx - width / 2 - labelPad,
          y1: c.sy - gap - lineH - labelPad / 2,
          x2: c.sx + width / 2 + labelPad,
          y2: c.sy - gap + labelPad / 2,
        },
      },
      {
        x: c.sx - gap - width,
        y: c.sy,
        box: {
          x1: c.sx - gap - width - labelPad,
          y1: c.sy - lineH / 2 - labelPad / 2,
          x2: c.sx - gap + labelPad,
          y2: c.sy + lineH / 2 + labelPad / 2,
        },
      },
    ];

    for (let t = 0; t < tries.length; t += 1) {
      const attempt = tries[t];
      const box = attempt.box;
      if (box.x1 < 2 || box.x2 > vw - 2 || box.y1 < 2 || box.y2 > vh - 2) continue;
      if (dotGrid.intersectsAny(box)) continue;
      if (labelGrid.intersectsAny(box)) continue;
      labelGrid.insert(box);
      placed.push({
        nodeIndex: c.nodeIndex,
        text,
        x: attempt.x,
        y: attempt.y,
        box,
        priority: c.priority,
      });
      break;
    }
  }

  return placed;
}
