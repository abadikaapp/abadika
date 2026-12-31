import type { Bounds, MapLayout } from "./layout.js";
import type { VisibilityState } from "./visibility.js";

export interface FocusRingPosition {
  x: number;
  y: number;
  depth: 0 | 1 | 2;
  /** Outward radial angle in radians from the focused root (0 for root). */
  angle: number;
}

export interface FocusArrangement {
  rootIndex: number;
  positions: Map<number, FocusRingPosition>;
  bounds: Bounds;
  /** Visible links directly incident to the focused root. */
  rootLinkCount: number;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * A dedicated ring arrangement for Focus, shaped to the map (`aspect` = width / height):
 * - Focused note sits at the centre (anchored at its map position so the animated move
 *   radiates smoothly out from where the user clicked and returns smoothly on exit).
 * - Depth-1 neighbours sit evenly on one landscape ring (or two staggered rings when > 12).
 * - Depth-2 neighbours sit on an outer ring ordered by their depth-1 parent angle so
 *   depth-1 -> depth-2 spokes stay short and non-crossing.
 */
export function computeFocusArrangement(
  layout: MapLayout,
  visibility: VisibilityState,
  aspect = 1.6,
): FocusArrangement | null {
  const rootIdx = visibility.focusRootIndex;
  if (rootIdx < 0 || rootIdx >= layout.nodes.length) return null;
  const root = layout.nodes[rootIdx];
  const cx = root.x;
  const cy = root.y;

  const positions = new Map<number, FocusRingPosition>();
  positions.set(rootIdx, { x: cx, y: cy, depth: 0, angle: 0 });

  const d1: number[] = [];
  const d2: number[] = [];
  for (const [nodeIdx, info] of visibility.focusNeighbors.entries()) {
    if (visibility.mapHidden[nodeIdx]) continue;
    if (info.depth === 1) d1.push(nodeIdx);
    else if (info.depth === 2) d2.push(nodeIdx);
  }

  // Deterministic order: group by primary relation & direction, then hub degree DESC, key ASC.
  d1.sort((a, b) => {
    const ia = visibility.focusNeighbors.get(a);
    const ib = visibility.focusNeighbors.get(b);
    const ra = ia?.rels[0]?.rel ?? "";
    const rb = ib?.rels[0]?.rel ?? "";
    const oa = ia?.rels[0]?.outgoing ? 0 : 1;
    const ob = ib?.rels[0]?.outgoing ? 0 : 1;
    return (
      compareCodeUnits(ra, rb) ||
      oa - ob ||
      layout.nodes[b].degree - layout.nodes[a].degree ||
      compareCodeUnits(layout.nodes[a].key, layout.nodes[b].key)
    );
  });

  const aspectX = Math.max(1, Math.min(2, aspect * 0.85));
  const d1Dual = d1.length > 12;
  const r1Inner = d1Dual
    ? Math.max(200, Math.min(300, d1.length * 12))
    : Math.max(160, Math.min(260, d1.length * 24));
  const r1Outer = d1Dual ? r1Inner + 96 : r1Inner;
  const startAngle = -Math.PI / 2 + (d1.length > 0 ? Math.PI / Math.max(6, d1.length) : 0);

  const d1AngleByIndex = new Map<number, number>();
  for (let i = 0; i < d1.length; i += 1) {
    const idx = d1[i];
    const angle = startAngle + (i * Math.PI * 2) / Math.max(1, d1.length);
    const r = d1Dual && i % 2 === 1 ? r1Outer : r1Inner;
    const x = cx + Math.cos(angle) * r * aspectX;
    const y = cy + Math.sin(angle) * r;
    positions.set(idx, { x, y, depth: 1, angle });
    d1AngleByIndex.set(idx, angle);
  }

  // Order depth-2 neighbours around the outer ring by their depth-1 parent angle.
  if (d2.length > 0) {
    const d2WithAngle = d2.map((idx) => {
      let sx = 0;
      let sy = 0;
      let count = 0;
      for (const ei of layout.edgesByNode[idx]) {
        const edge = layout.edges[ei];
        const other = edge.fromIndex === idx ? edge.toIndex : edge.fromIndex;
        const pAngle = d1AngleByIndex.get(other);
        if (pAngle !== undefined) {
          sx += Math.cos(pAngle);
          sy += Math.sin(pAngle);
          count += 1;
        }
      }
      const parentAngle = count > 0 ? Math.atan2(sy, sx) : 0;
      return { idx, parentAngle };
    });
    d2WithAngle.sort(
      (a, b) =>
        a.parentAngle - b.parentAngle ||
        compareCodeUnits(layout.nodes[a.idx].key, layout.nodes[b.idx].key),
    );

    const d2Dual = d2WithAngle.length > 18;
    const r2Inner = r1Outer + 100;
    const r2Outer = d2Dual ? r2Inner + 70 : r2Inner;
    // Start the ring aligned to the first node's parent angle so spokes radiate cleanly outward.
    const baseA = d2WithAngle[0].parentAngle;
    for (let i = 0; i < d2WithAngle.length; i += 1) {
      const { idx } = d2WithAngle[i];
      const angle = baseA + (i * Math.PI * 2) / d2WithAngle.length;
      const r = d2Dual && i % 2 === 1 ? r2Outer : r2Inner;
      const x = cx + Math.cos(angle) * r * aspectX;
      const y = cy + Math.sin(angle) * r;
      positions.set(idx, { x, y, depth: 2, angle });
    }
  }

  let minX = cx;
  let maxX = cx;
  let minY = cy;
  let maxY = cy;
  for (const pos of positions.values()) {
    if (pos.x < minX) minX = pos.x;
    if (pos.x > maxX) maxX = pos.x;
    if (pos.y < minY) minY = pos.y;
    if (pos.y > maxY) maxY = pos.y;
  }

  // Reserve comfortable outward label margin around the rings so Focus fills the map cleanly.
  const padX = d1.length === 0 ? 140 : 150;
  const padY = d1.length === 0 ? 100 : 64;
  const bounds: Bounds = {
    minX: minX - padX,
    minY: minY - padY,
    maxX: maxX + padX,
    maxY: maxY + padY,
  };

  let rootLinkCount = 0;
  for (const ei of layout.edgesByNode[rootIdx]) {
    const edge = layout.edges[ei];
    if (!visibility.mapHidden[edge.fromIndex] && !visibility.mapHidden[edge.toIndex]) {
      rootLinkCount += 1;
    }
  }

  return { rootIndex: rootIdx, positions, bounds, rootLinkCount };
}
