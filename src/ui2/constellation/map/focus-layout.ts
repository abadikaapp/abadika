import type { Bounds, MapLayout } from "./layout.js";
import { FOCUS_TITLE_WIDTH } from "./title-plan.js";
import type { VisibilityState } from "./visibility.js";

export interface FocusRingPosition {
  x: number;
  y: number;
  depth: 0 | 1 | 2;
  /** First-step note this second-step note belongs to, else -1. */
  parent: number;
}

export interface FocusArrangement {
  rootIndex: number;
  positions: Map<number, FocusRingPosition>;
  bounds: Bounds;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const PADDING = 30;
const DOT_STEP = 14;

/**
 * A dedicated arrangement for Focus, in screen-sized units so that fitting `bounds`
 * gives a zoom of about 1:
 * - The focused note stays where it is, in the middle.
 * - Its neighbours sit on a wide oval, half on each side, evenly spaced downwards so
 *   that their titles (on the outer side) never stack.
 * - Second-step notes fan out beside the first-step note they belong to.
 */
export function computeFocusArrangement(
  layout: MapLayout,
  visibility: VisibilityState,
  viewport: { width: number; height: number },
): FocusArrangement | null {
  const rootIdx = visibility.focusRootIndex;
  if (rootIdx < 0 || rootIdx >= layout.nodes.length) return null;
  const root = layout.nodes[rootIdx];
  const cx = root.x;
  const cy = root.y;

  const positions = new Map<number, FocusRingPosition>();
  positions.set(rootIdx, { x: cx, y: cy, depth: 0, parent: -1 });

  const d1: number[] = [];
  const d2: number[] = [];
  for (const [nodeIdx, info] of visibility.focusNeighbors.entries()) {
    if (visibility.mapHidden[nodeIdx]) continue;
    if (info.depth === 1) d1.push(nodeIdx);
    else if (info.depth === 2) d2.push(nodeIdx);
  }
  const byKey = (a: number, b: number): number => compareCodeUnits(layout.nodes[a].key, layout.nodes[b].key);

  // Deterministic order: by relation and direction, then hub degree, then key.
  d1.sort((a, b) => {
    const ia = visibility.focusNeighbors.get(a)?.rels[0];
    const ib = visibility.focusNeighbors.get(b)?.rels[0];
    return (
      compareCodeUnits(ia?.rel ?? "", ib?.rel ?? "") ||
      (ia?.outgoing ? 0 : 1) - (ib?.outgoing ? 0 : 1) ||
      layout.nodes[b].degree - layout.nodes[a].degree ||
      byKey(a, b)
    );
  });

  const children = new Map<number, number[]>(d1.map((i) => [i, []]));
  const rankOf = new Map(d1.map((i, rank) => [i, rank]));
  for (const idx of d2.sort(byKey)) {
    let parent = -1;
    for (const ei of layout.edgesByNode[idx]) {
      const edge = layout.edges[ei];
      const other = edge.fromIndex === idx ? edge.toIndex : edge.fromIndex;
      const rank = rankOf.get(other);
      if (rank !== undefined && (parent < 0 || rank < rankOf.get(parent)!)) parent = other;
    }
    if (parent >= 0) children.get(parent)!.push(idx);
  }

  const width = Math.max(480, viewport.width - PADDING * 2);
  const height = Math.max(360, viewport.height - PADDING * 2);
  const twoSteps = d2.length > 0;
  const ry = height / 2 - 20;
  const reachOut = FOCUS_TITLE_WIDTH + 40;
  const rx = twoSteps
    ? Math.max(90, Math.min(220, width / 2 - reachOut - 100))
    : Math.max(150, Math.min(360, width / 2 - FOCUS_TITLE_WIDTH - 30));

  const half = Math.ceil(d1.length / 2);
  const minX: number[] = [cx - width / 2, cx + width / 2];
  const minY: number[] = [cy - height / 2, cy + height / 2];
  for (const [side, list] of [[1, d1.slice(0, half)], [-1, d1.slice(half)]] as const) {
    if (list.length === 0) continue;
    const roomy = Math.min(80, (ry * 2) / list.length);
    let rows = list.map((i) => Math.max(roomy, Math.min(children.get(i)!.length, 5) * DOT_STEP + 20));
    const total = rows.reduce((sum, h) => sum + h, 0);
    if (total > ry * 2) rows = rows.map((h) => (h * ry * 2) / total);
    let top = -rows.reduce((sum, h) => sum + h, 0) / 2;
    list.forEach((idx, row) => {
      const band = rows[row];
      const dy = top + band / 2;
      top += band;
      const dx = side * rx * Math.sqrt(Math.max(0.1, 1 - 0.75 * (dy / ry) ** 2));
      positions.set(idx, { x: cx + dx, y: cy + dy, depth: 1, parent: -1 });

      const kids = children.get(idx)!;
      // A fan going outward and down, so it stays clear of the parent's title. Every
      // line has its own angle; near and far dots alternate so that they stay apart.
      const drop = Math.min(band * 0.75, (kids.length - 1) * DOT_STEP);
      const arcs = Math.max(1, Math.ceil(kids.length / (Math.floor(drop / DOT_STEP) + 1)));
      kids.forEach((kid, j) => {
        const angle = kids.length > 1 ? Math.atan2((drop * j) / (kids.length - 1), reachOut) : 0;
        const radius = reachOut + (j % arcs) * 22;
        positions.set(kid, {
          x: cx + dx + side * radius * Math.cos(angle),
          y: cy + dy + radius * Math.sin(angle),
          depth: 2,
          parent: idx,
        });
      });
    });
  }

  for (const pos of positions.values()) {
    minX.push(pos.x - (pos.x < cx ? 20 : 0), pos.x + (pos.x > cx ? 20 : 0));
    minY.push(pos.y - 30, pos.y + 30);
  }
  return {
    rootIndex: rootIdx,
    positions,
    bounds: { minX: Math.min(...minX), minY: Math.min(...minY), maxX: Math.max(...minX), maxY: Math.max(...minY) },
  };
}
