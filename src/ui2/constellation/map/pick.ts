import { screenToWorld, worldToScreen, type CameraState, type Viewport } from "./camera.js";
import type { ScreenBox } from "./label-placement.js";
import type { LayoutNode, MapLayout } from "./layout.js";

export interface PickIndex {
  readonly minX: number;
  readonly minY: number;
  readonly cellSize: number;
  readonly buckets: Map<number, number[]>;
}

export interface TopicHitTarget {
  slug: string;
  box: ScreenBox;
}

const MIN_CELL_WORLD = 40;
const MAX_AXIS_CELLS = 64;

function cellKey(cx: number, cy: number): number {
  return (cx + 1024) * 4096 + (cy + 1024);
}

/** Build a spatial grid over laid-out nodes with a bounded cell count. */
export function createPickIndex(layout: MapLayout): PickIndex {
  const buckets = new Map<number, number[]>();
  const nodes = layout.nodes;
  if (nodes.length === 0) {
    return { minX: 0, minY: 0, cellSize: MIN_CELL_WORLD, buckets };
  }
  let minX = nodes[0].x;
  let maxX = nodes[0].x;
  let minY = nodes[0].y;
  let maxY = nodes[0].y;
  for (let i = 1; i < nodes.length; i += 1) {
    if (nodes[i].x < minX) minX = nodes[i].x;
    if (nodes[i].x > maxX) maxX = nodes[i].x;
    if (nodes[i].y < minY) minY = nodes[i].y;
    if (nodes[i].y > maxY) maxY = nodes[i].y;
  }
  const span = Math.max(maxX - minX, maxY - minY, 1);
  const cellSize = Math.max(MIN_CELL_WORLD, span / MAX_AXIS_CELLS);
  const inv = 1 / cellSize;

  for (let i = 0; i < nodes.length; i += 1) {
    const cx = Math.floor((nodes[i].x - minX) * inv);
    const cy = Math.floor((nodes[i].y - minY) * inv);
    const k = cellKey(cx, cy);
    let list = buckets.get(k);
    if (!list) {
      list = [];
      buckets.set(k, list);
    }
    list.push(i);
  }
  return { minX, minY, cellSize, buckets };
}

/**
 * Find the closest visible note under screen point `(sx, sy)`.
 * Works reliably from minimum zoom (generous hit radius) to maximum zoom.
 */
export function pickNodeAtScreen(
  index: PickIndex,
  layout: MapLayout,
  camera: CameraState,
  viewport: Viewport,
  sx: number,
  sy: number,
  hiddenNodes?: Uint8Array,
): LayoutNode | null {
  if (layout.nodes.length === 0 || camera.zoom <= 0) return null;
  const world = screenToWorld(camera, viewport, sx, sy);
  // Generous screen hit target (at least 12px) plus max dot radius.
  const maxHitWorld = Math.max(12, 11 * camera.zoom + 4) / camera.zoom;
  const cellSpan = Math.ceil(maxHitWorld / index.cellSize);

  let best: LayoutNode | null = null;
  let bestDist2 = Number.POSITIVE_INFINITY;

  const testNode = (nodeIdx: number): void => {
    if (hiddenNodes && hiddenNodes[nodeIdx]) return;
    const node = layout.nodes[nodeIdx];
    const pt = worldToScreen(camera, viewport, node.x, node.y);
    const dx = pt.x - sx;
    const dy = pt.y - sy;
    const d2 = dx * dx + dy * dy;
    const hitScreenR = Math.max(12, node.r * camera.zoom + 4);
    if (d2 > hitScreenR * hitScreenR) return;
    if (
      best === null ||
      d2 < bestDist2 - 1e-6 ||
      (Math.abs(d2 - bestDist2) <= 1e-6 &&
        (node.degree > best.degree ||
          (node.degree === best.degree && node.key < best.key)))
    ) {
      best = node;
      bestDist2 = d2;
    }
  };

  // When zoomed far out, probing dozens of grid cells is slower than a flat scan.
  if (cellSpan <= 3) {
    const cx = Math.floor((world.x - index.minX) / index.cellSize);
    const cy = Math.floor((world.y - index.minY) / index.cellSize);
    for (let dx = -cellSpan; dx <= cellSpan; dx += 1) {
      for (let dy = -cellSpan; dy <= cellSpan; dy += 1) {
        const list = index.buckets.get(cellKey(cx + dx, cy + dy));
        if (!list) continue;
        for (let m = 0; m < list.length; m += 1) {
          testNode(list[m]);
        }
      }
    }
  } else {
    for (let i = 0; i < layout.nodes.length; i += 1) {
      testNode(i);
    }
  }

  return best;
}

/** Find a topic label hit box containing screen point `(sx, sy)`. */
export function pickTopicAtScreen(
  targets: readonly TopicHitTarget[],
  sx: number,
  sy: number,
): string | null {
  for (let i = 0; i < targets.length; i += 1) {
    const b = targets[i].box;
    if (sx >= b.x1 && sx <= b.x2 && sy >= b.y1 && sy <= b.y2) {
      return targets[i].slug;
    }
  }
  return null;
}
