import type {
  ConstellationGraph,
  CuratedKind,
  CuratedRel,
  CuratedStatus,
  GraphEdge,
  GraphNode,
} from "../types.js";

export interface LayoutNode {
  index: number;
  key: string;
  topicSlug: string;
  topicName: string;
  kind: CuratedKind;
  title: string;
  status: CuratedStatus;
  degree: number;
  x: number;
  y: number;
  r: number;
}

export interface LayoutEdge {
  index: number;
  fromIndex: number;
  toIndex: number;
  fromKey: string;
  toKey: string;
  rel: CuratedRel;
  /** Higher degree of its two ends, used to prioritize edges while moving. */
  maxDegree: number;
}

export interface LayoutTopic {
  slug: string;
  name: string;
  /** Active notes count (Decision 9: never claimed to equal drawn dots). */
  activeCount: number;
  drawnCount: number;
  x: number;
  y: number;
  /** 98th-percentile radius of this topic's notes from its centre. */
  radius: number;
  /** Highest visual edge (min y - r) among this topic's notes, for title placement. */
  topY: number;
  /** Lowest visual edge (max y + r) among this topic's notes. */
  bottomY: number;
  /** Quantized base radius step so growth inside a step moves no other topic. */
  stepRadius: number;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface MapLayout {
  nodes: LayoutNode[];
  nodeByKey: Map<string, LayoutNode>;
  /** Edges sorted by Decision 13 priority: maxDegree DESC, fromKey, rel, toKey. */
  edges: LayoutEdge[];
  /** Incident edge indices per node index. */
  edgesByNode: number[][];
  topics: LayoutTopic[];
  topicBySlug: Map<string, LayoutTopic>;
  bounds: Bounds;
}

export interface LayoutJob {
  /** Advance layout work for up to `budgetMs` (default 8 ms). Returns true when finished. */
  step(budgetMs?: number): boolean;
  /** Finish synchronously (for tests). */
  runToCompletion(): MapLayout;
  readonly done: boolean;
  readonly progress: number;
  result(): MapLayout | null;
}

const BASE_SPACING = 34;
const BASE_STEP_RADIUS = 56;
const STEP_FACTOR = 1.18;
const TOPIC_PACK_SCALE = 0.87;
const TOPIC_PAD = 18;
const TOPIC_TITLE_HEADROOM = 96;
const GRAVITY_ASPECT = 1.82;
const RELAX_ITERATIONS = 26;
const POLISH_PASSES = 14;
const MAX_GRID_CELLS_PER_AXIS = 64;

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Deterministic 32-bit FNV-1a hash with Murmur3 final avalanche mix. */
function hash32(text: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/** Two independent uniform numbers in [0, 1) derived solely from `key`. */
function keyHashPair(key: string): [number, number] {
  const a = hash32(key, 0x811c9dc5);
  const b = hash32(key, 0x9e3779b9);
  return [a / 4294967296, b / 4294967296];
}

/**
 * World-unit dot radius from link degree.
 * Unlinked notes stay small and quiet (2.5); linked notes grow clearly with degree (4.9..12.0).
 */
export function nodeRadius(degree: number): number {
  const safe = Number.isFinite(degree) && degree > 0 ? degree : 0;
  if (safe === 0) return 2.5;
  return Math.round((3.2 + Math.min(8.8, Math.sqrt(safe) * 1.7)) * 100) / 100;
}

/**
 * Screen-pixel dot radius scaling more slowly than zoom:
 * zoom^0.75 when zoomed out (zoom <= 1), sqrt(zoom) when zoomed in (zoom > 1),
 * clamped so faint stars stay crisp and hubs never overwhelm close-up views.
 */
export function dotScreenRadius(worldR: number, zoom: number): number {
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const scale = z <= 1 ? Math.pow(Math.max(0.04, z), 0.75) : Math.sqrt(z);
  return Math.max(1.8, Math.min(20, worldR * scale));
}

/** Quantized topic radius step (1.18x steps, ~39% note growth per step). */
export function topicStepRadius(count: number): number {
  const n = Math.max(1, Math.floor(count));
  const raw = Math.max(BASE_STEP_RADIUS, BASE_SPACING * Math.sqrt(n / Math.PI) * 1.12);
  let step = BASE_STEP_RADIUS;
  while (step < raw) step *= STEP_FACTOR;
  return Math.round(step * 100) / 100;
}

/** Soft organic radial contour factor (never a hard circle), deterministic per topic. */
function organicContourFactor(theta: number, phase1: number, phase2: number): number {
  const wave =
    1 +
    0.08 * Math.cos(3 * theta + phase1) +
    0.05 * Math.sin(5 * theta + phase2);
  // Gently flatten the top crown slightly so topic titles breathe cleanly above dots.
  const topSin = Math.max(0, -Math.sin(theta));
  const crownFlatten = 0.05 * topSin * topSin * topSin;
  return Math.max(0.82, Math.min(1.06, wave - crownFlatten));
}

interface ComponentBody {
  stableKey: string;
  members: number[];
  localX: Float64Array;
  localY: Float64Array;
  radius: number;
}

/**
 * Lay out one linked component as a zero-crossing radial tree/star with short links.
 * High-degree hubs (> 7 direct children) alternate staggered inner/outer rings so
 * every spoke stays short without colliding or crossing.
 */
function layoutLinkedComponent(
  members: number[],
  adj: number[][],
  nodes: readonly GraphNode[],
  spacing: number,
): ComponentBody {
  // Root: highest intra-topic degree, tie-break smallest key.
  let root = members[0];
  let bestDeg = adj[root].length;
  for (let i = 1; i < members.length; i += 1) {
    const m = members[i];
    const d = adj[m].length;
    if (d > bestDeg || (d === bestDeg && compareCodeUnits(nodes[m].key, nodes[root].key) < 0)) {
      root = m;
      bestDeg = d;
    }
  }
  const stableKey = nodes[root].key;
  const localIndex = new Map<number, number>();
  for (let i = 0; i < members.length; i += 1) localIndex.set(members[i], i);

  const localX = new Float64Array(members.length);
  const localY = new Float64Array(members.length);
  const [hAngle] = keyHashPair(stableKey);
  const baseAngle = hAngle * Math.PI * 2;

  if (members.length === 2) {
    const other = members[0] === root ? members[1] : members[0];
    const half = spacing * 0.58;
    const ri = localIndex.get(root)!;
    const oi = localIndex.get(other)!;
    localX[ri] = -Math.cos(baseAngle) * half;
    localY[ri] = -Math.sin(baseAngle) * half;
    localX[oi] = Math.cos(baseAngle) * half;
    localY[oi] = Math.sin(baseAngle) * half;
    return { stableKey, members, localX, localY, radius: half + spacing * 0.3 };
  }

  // Deterministic BFS spanning tree rooted at `root`.
  const children = new Map<number, number[]>();
  const visited = new Set<number>([root]);
  const bfsOrder: number[] = [root];
  for (let head = 0; head < bfsOrder.length; head += 1) {
    const u = bfsOrder[head];
    const kids: number[] = [];
    const nbrs = adj[u]
      .filter((v) => !visited.has(v))
      .sort((a, b) => compareCodeUnits(nodes[a].key, nodes[b].key));
    for (const v of nbrs) {
      if (visited.has(v)) continue;
      visited.add(v);
      kids.push(v);
      bfsOrder.push(v);
    }
    children.set(u, kids);
  }

  // Bottom-up subtree weights for angular wedges.
  const weight = new Map<number, number>();
  for (let i = bfsOrder.length - 1; i >= 0; i -= 1) {
    const u = bfsOrder[i];
    const kids = children.get(u) ?? [];
    if (kids.length === 0) {
      weight.set(u, 1);
    } else {
      let sum = 0;
      for (const c of kids) sum += weight.get(c) ?? 1;
      weight.set(u, sum);
    }
  }

  const rootKids = children.get(root) ?? [];
  const leafKids = rootKids.filter((c) => (children.get(c)?.length ?? 0) === 0);
  const branchKids = rootKids.filter((c) => (children.get(c)?.length ?? 0) > 0);

  // Interleave branch children evenly among leaf children so subtrees radiate cleanly apart.
  const orderedRootKids: number[] = [];
  if (branchKids.length === 0) {
    orderedRootKids.push(...leafKids);
  } else if (leafKids.length === 0) {
    orderedRootKids.push(...branchKids);
  } else {
    const total = rootKids.length;
    const slots = new Array<number>(total).fill(-1);
    for (let b = 0; b < branchKids.length; b += 1) {
      const pos = Math.floor((b * total) / branchKids.length);
      let idx = pos;
      while (slots[idx] !== -1) idx = (idx + 1) % total;
      slots[idx] = branchKids[b];
    }
    let li = 0;
    for (let s = 0; s < total; s += 1) {
      if (slots[s] === -1) slots[s] = leafKids[li++];
    }
    orderedRootKids.push(...slots);
  }

  // Allocate angular wedges around root.
  const kidWeights = orderedRootKids.map((c) => {
    const isBranch = (children.get(c)?.length ?? 0) > 0;
    if (!isBranch) return 1.0;
    const w = weight.get(c) ?? 1;
    return Math.max(1.8, Math.pow(w, 0.82));
  });
  const totalWeight = Math.max(1, kidWeights.reduce((a, b) => a + b, 0));

  const k = orderedRootKids.length;
  const dualRing = k > 7;
  const ringCount = dualRing ? Math.ceil(k / 2) : k;
  const rInner = Math.max(
    spacing * 1.14,
    Math.min(spacing * 1.75, (ringCount * spacing * 0.96) / (Math.PI * 2)),
  );
  const rOuter = dualRing ? Math.min(spacing * 2.48, Math.max(rInner + spacing * 0.82, spacing * 1.98)) : rInner;

  // Recursive placement of subtrees inside strictly non-overlapping angular sectors.
  const placeSubtree = (
    u: number,
    ux: number,
    uy: number,
    sectorStart: number,
    sectorEnd: number,
  ): void => {
    const kids = children.get(u) ?? [];
    if (kids.length === 0) return;
    const midDir = (sectorStart + sectorEnd) / 2;
    const sectorSpan = Math.max(0.2, sectorEnd - sectorStart);
    const m = kids.length;

    // Fan children outward from parent (ux, uy) keeping every link short (1.15..2.05 * S).
    const useDual = m > 5;
    const localFan = Math.min(Math.PI * 0.92, Math.max(sectorSpan * 0.95, Math.min(Math.PI * 0.82, m * 0.32)));
    const wList = kids.map((c) => {
      const subW = weight.get(c) ?? 1;
      return subW <= 1 ? 1 : Math.max(1.4, Math.pow(subW, 0.8));
    });
    const wSum = Math.max(1, wList.reduce((a, b) => a + b, 0));

    let curAngle = midDir - localFan / 2;
    let curSector = sectorStart;
    for (let idx = 0; idx < m; idx += 1) {
      const c = kids[idx];
      const frac = wList[idx] / wSum;
      const fanStep = localFan * frac;
      const secStep = sectorSpan * frac;
      const angle = curAngle + fanStep / 2;
      const subStart = curSector;
      const subEnd = curSector + secStep;
      curAngle += fanStep;
      curSector += secStep;

      const hasKids = (children.get(c)?.length ?? 0) > 0;
      const stepR = hasKids
        ? spacing * 1.32
        : useDual && idx % 2 === 1
          ? spacing * 1.92
          : spacing * 1.18;
      const cx = ux + Math.cos(angle) * stepR;
      const cy = uy + Math.sin(angle) * stepR;
      const ci = localIndex.get(c)!;
      localX[ci] = cx;
      localY[ci] = cy;
      if (hasKids) {
        placeSubtree(c, cx, cy, subStart, subEnd);
      }
    }
  };

  const rootLi = localIndex.get(root)!;
  localX[rootLi] = 0;
  localY[rootLi] = 0;

  let angleCursor = baseAngle;
  for (let idx = 0; idx < k; idx += 1) {
    const c = orderedRootKids[idx];
    const span = (Math.PI * 2 * kidWeights[idx]) / totalWeight;
    const aStart = angleCursor;
    const aEnd = angleCursor + span;
    const angle = aStart + span / 2;
    angleCursor = aEnd;

    const isBranch = (children.get(c)?.length ?? 0) > 0;
    const dist = isBranch
      ? Math.min(spacing * 2.45, (dualRing ? rOuter : rInner) + spacing * 0.16)
      : dualRing && idx % 2 === 1
        ? rOuter
        : rInner;
    const cx = Math.cos(angle) * dist;
    const cy = Math.sin(angle) * dist;
    const ci = localIndex.get(c)!;
    localX[ci] = cx;
    localY[ci] = cy;
    if (isBranch) {
      placeSubtree(c, cx, cy, aStart, aEnd);
    }
  }

  // Recenter body to its centroid.
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < members.length; i += 1) {
    sumX += localX[i];
    sumY += localY[i];
  }
  const meanX = sumX / members.length;
  const meanY = sumY / members.length;
  let maxR = 0;
  for (let i = 0; i < members.length; i += 1) {
    localX[i] -= meanX;
    localY[i] -= meanY;
    const d = Math.hypot(localX[i], localY[i]);
    if (d > maxR) maxR = d;
  }

  return {
    stableKey,
    members,
    localX,
    localY,
    radius: maxR + spacing * 0.35,
  };
}

interface TopicWork {
  slug: string;
  name: string;
  activeCount: number;
  nodes: GraphNode[];
  edges: Array<[number, number]>;
  edgeRest: Float64Array;
  stepRadius: number;
  targetRadius: number;
  spacing: number;
  phase1: number;
  phase2: number;
  isLinked: Uint8Array;
  homeX: Float64Array;
  homeY: Float64Array;
  x: Float64Array;
  y: Float64Array;
  r: Float64Array;
  fx: Float64Array;
  fy: Float64Array;
  initialized: boolean;
  iter: number;
  polishPass: number;
  finished: boolean;
  actualRadius: number;
  topY: number;
}

function createTopicWork(
  slug: string,
  name: string,
  activeCount: number,
  rawNodes: GraphNode[],
  allEdges: readonly GraphEdge[],
): TopicWork {
  const nodes = rawNodes.slice().sort((a, b) => compareCodeUnits(a.key, b.key));
  const n = nodes.length;
  const stepRadius = topicStepRadius(n);
  // Keep spacing constant within a step so adding notes inside a step does not globally rescale the topic.
  const targetRadius = stepRadius * 0.85;
  const spacing = BASE_SPACING * 1.02;
  const [p1, p2] = keyHashPair(slug);

  const indexByKey = new Map<string, number>();
  const r = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    indexByKey.set(nodes[i].key, i);
    r[i] = nodeRadius(nodes[i].degree);
  }

  const pairSet = new Set<string>();
  const edges: Array<[number, number]> = [];
  for (const edge of allEdges) {
    const a = indexByKey.get(edge.from_key);
    const b = indexByKey.get(edge.to_key);
    if (a === undefined || b === undefined || a === b) continue;
    const lo = a < b ? a : b;
    const hi = a < b ? b : a;
    const id = `${lo}:${hi}`;
    if (pairSet.has(id)) continue;
    pairSet.add(id);
    edges.push([lo, hi]);
  }
  edges.sort((p, q) => p[0] - q[0] || p[1] - q[1]);

  return {
    slug,
    name,
    activeCount,
    nodes,
    edges,
    edgeRest: new Float64Array(edges.length),
    stepRadius,
    targetRadius,
    spacing,
    phase1: p1 * Math.PI * 2,
    phase2: p2 * Math.PI * 2,
    isLinked: new Uint8Array(n),
    homeX: new Float64Array(n),
    homeY: new Float64Array(n),
    x: new Float64Array(n),
    y: new Float64Array(n),
    r,
    fx: new Float64Array(n),
    fy: new Float64Array(n),
    initialized: n <= 1,
    iter: 0,
    polishPass: 0,
    finished: n <= 1,
    actualRadius: n <= 1 ? (n === 1 ? r[0] + 10 : 20) : targetRadius,
    topY: n === 1 ? -r[0] : -targetRadius,
  };
}

/**
 * Phase 0 for a topic: decompose into connected components, lay out each linked
 * component as a planar body, pack components snugly around the topic centre,
 * and place loose stars at deterministic organic homes.
 */
function initializeTopicBodies(work: TopicWork): void {
  const n = work.nodes.length;
  if (n <= 1) {
    work.initialized = true;
    work.finished = true;
    return;
  }
  const { nodes, edges, spacing, targetRadius, stepRadius, phase1, phase2, x, y, homeX, homeY, isLinked } = work;

  const adj: number[][] = Array.from({ length: n }, () => []);
  for (let e = 0; e < edges.length; e += 1) {
    const [a, b] = edges[e];
    adj[a].push(b);
    adj[b].push(a);
  }

  const visited = new Uint8Array(n);
  const linkedBodies: ComponentBody[] = [];
  const looseIndices: number[] = [];

  for (let i = 0; i < n; i += 1) {
    if (visited[i]) continue;
    if (adj[i].length === 0) {
      visited[i] = 1;
      looseIndices.push(i);
      continue;
    }
    const members: number[] = [];
    const stack: number[] = [i];
    visited[i] = 1;
    while (stack.length > 0) {
      const u = stack.pop()!;
      members.push(u);
      isLinked[u] = 1;
      for (const v of adj[u]) {
        if (!visited[v]) {
          visited[v] = 1;
          stack.push(v);
        }
      }
    }
    members.sort((a, b) => a - b);
    linkedBodies.push(layoutLinkedComponent(members, adj, nodes, spacing));
  }

  // Largest linked components anchor the topic first; ties break deterministically by stableKey.
  linkedBodies.sort(
    (a, b) => b.members.length - a.members.length || compareCodeUnits(a.stableKey, b.stableKey),
  );

  // Pack linked bodies snugly with node-to-node clearance >= 1.12 * spacing.
  const placedX: number[] = [];
  const placedY: number[] = [];
  const minClear2 = (spacing * 1.12) * (spacing * 1.12);
  const maxBound = stepRadius * 0.86;

  const fitsBodyAt = (body: ComponentBody, ox: number, oy: number, strictContour: boolean): boolean => {
    for (let i = 0; i < body.members.length; i += 1) {
      const px = ox + body.localX[i];
      const py = oy + body.localY[i];
      const radial = Math.hypot(px, py);
      if (radial > maxBound) return false;
      if (strictContour) {
        const lim = targetRadius * organicContourFactor(Math.atan2(py, px), phase1, phase2);
        if (radial > lim) return false;
      }
      for (let j = 0; j < placedX.length; j += 1) {
        const dx = px - placedX[j];
        const dy = py - placedY[j];
        if (dx * dx + dy * dy < minClear2) return false;
      }
    }
    return true;
  };

  for (let bIdx = 0; bIdx < linkedBodies.length; bIdx += 1) {
    const body = linkedBodies[bIdx];
    const [h1, h2] = keyHashPair(body.stableKey);
    const prefAngle = h1 * Math.PI * 2;
    let bestOx = 0;
    let bestOy = 0;
    let found = false;

    if (bIdx === 0) {
      // Anchor the largest component near the heart of the topic.
      const jitterR = body.members.length >= 10 ? 0 : Math.min(spacing * 0.6, targetRadius * 0.25) * h2;
      bestOx = Math.cos(prefAngle) * jitterR;
      bestOy = Math.sin(prefAngle) * jitterR;
      found = true;
    } else {
      // Give each linked group its own stable home derived from its stable key hash,
      // then nudge locally outward only if needed to clear already-placed groups.
      const maxHomeR = Math.max(spacing, targetRadius * 0.86 - body.radius * 0.45);
      const minHomeR = Math.min(maxHomeR, spacing * 1.6);
      const homeR = minHomeR + Math.sqrt(h2) * Math.max(0, maxHomeR - minHomeR);
      const hx = Math.cos(prefAngle) * homeR;
      const hy = Math.sin(prefAngle) * homeR;

      if (fitsBodyAt(body, hx, hy, true)) {
        bestOx = hx;
        bestOy = hy;
        found = true;
      } else {
        // Local search around the group's own home (hx, hy) so changes elsewhere do not move it.
        const stepDist = spacing * 0.35;
        const maxLocalR = targetRadius * 1.25;
        const localDirs = 12;
        for (const strictContour of [true, false]) {
          for (let dr = stepDist; dr <= maxLocalR && !found; dr += stepDist) {
            for (let dIdx = 0; dIdx < localDirs; dIdx += 1) {
              const theta = prefAngle + (dIdx * Math.PI * 2) / localDirs;
              const ox = hx + Math.cos(theta) * dr;
              const oy = hy + Math.sin(theta) * dr;
              if (fitsBodyAt(body, ox, oy, strictContour)) {
                bestOx = ox;
                bestOy = oy;
                found = true;
                break;
              }
            }
          }
          if (found) break;
        }
      }
      if (!found) {
        bestOx = hx;
        bestOy = hy;
      }
    }

    for (let i = 0; i < body.members.length; i += 1) {
      const idx = body.members[i];
      const px = bestOx + body.localX[i];
      const py = bestOy + body.localY[i];
      x[idx] = px;
      y[idx] = py;
      homeX[idx] = px;
      homeY[idx] = py;
      placedX.push(px);
      placedY.push(py);
    }
  }

  // Record each edge's clean tree rest length so relaxation preserves short planar shapes.
  for (let e = 0; e < edges.length; e += 1) {
    const [a, b] = edges[e];
    const d = Math.hypot(x[b] - x[a], y[b] - y[a]);
    work.edgeRest[e] = Math.max(spacing * 1.12, Math.min(spacing * 2.45, d));
  }

  // Place loose notes at deterministic hashed homes inside the organic contour.
  for (let k = 0; k < looseIndices.length; k += 1) {
    const idx = looseIndices[k];
    const [h1, h2] = keyHashPair(nodes[idx].key);
    const angle = h1 * Math.PI * 2;
    const contour = organicContourFactor(angle, phase1, phase2);
    const dist = Math.sqrt(0.03 + 0.92 * h2) * targetRadius * contour;
    const lx = Math.cos(angle) * dist;
    const ly = Math.sin(angle) * dist;
    homeX[idx] = lx;
    homeY[idx] = ly;
    x[idx] = lx;
    y[idx] = ly;
  }

  work.initialized = true;
}

/** Build a bounded spatial grid over a topic's nodes. */
function buildTopicGrid(
  x: Float64Array,
  y: Float64Array,
  n: number,
  minCellSize: number,
): { buckets: Map<number, number[]>; cellX: Int32Array; cellY: Int32Array } {
  let minX = x[0];
  let maxX = x[0];
  let minY = y[0];
  let maxY = y[0];
  for (let i = 1; i < n; i += 1) {
    if (x[i] < minX) minX = x[i];
    if (x[i] > maxX) maxX = x[i];
    if (y[i] < minY) minY = y[i];
    if (y[i] > maxY) maxY = y[i];
  }
  const span = Math.max(maxX - minX, maxY - minY, 1);
  const cellSize = Math.max(minCellSize, span / MAX_GRID_CELLS_PER_AXIS);
  const invCell = 1 / cellSize;
  const buckets = new Map<number, number[]>();
  const cellX = new Int32Array(n);
  const cellY = new Int32Array(n);

  for (let i = 0; i < n; i += 1) {
    const cx = Math.floor((x[i] - minX) * invCell);
    const cy = Math.floor((y[i] - minY) * invCell);
    cellX[i] = cx;
    cellY[i] = cy;
    const k = (cx + 1024) * 4096 + (cy + 1024);
    let list = buckets.get(k);
    if (!list) {
      list = [];
      buckets.set(k, list);
    }
    list.push(i);
  }
  return { buckets, cellX, cellY };
}

/**
 * Phase 1: even-spacing relaxation.
 * Loose notes flow smoothly into voids with uniform spacing while linked constellations
 * hold their short-link, zero-crossing shape.
 */
function runTopicRelaxIteration(work: TopicWork): void {
  const n = work.nodes.length;
  const { x, y, r, fx, fy, homeX, homeY, isLinked, spacing, targetRadius, stepRadius, phase1, phase2 } = work;
  fx.fill(0);
  fy.fill(0);

  const cutoff = spacing * 1.48;
  const cutoff2 = cutoff * cutoff;
  const eqDist = spacing * 1.06;
  const { buckets, cellX, cellY } = buildTopicGrid(x, y, n, cutoff);

  for (let i = 0; i < n; i += 1) {
    const cx = cellX[i];
    const cy = cellY[i];
    for (let dxC = -1; dxC <= 1; dxC += 1) {
      for (let dyC = -1; dyC <= 1; dyC += 1) {
        const list = buckets.get((cx + dxC + 1024) * 4096 + (cy + dyC + 1024));
        if (!list) continue;
        for (let m = 0; m < list.length; m += 1) {
          const j = list[m];
          if (j <= i) continue;
          const dx = x[j] - x[i];
          const dy = y[j] - y[i];
          const d2 = dx * dx + dy * dy;
          if (d2 >= cutoff2) continue;
          let dist = Math.sqrt(d2);
          let ux: number;
          let uy: number;
          if (dist < 1e-4) {
            const angle = (i * 2.3999632 + j * 1.1) % (Math.PI * 2);
            ux = Math.cos(angle);
            uy = Math.sin(angle);
            dist = 1e-3;
          } else {
            ux = dx / dist;
            uy = dy / dist;
          }
          const minSep = Math.max(eqDist, r[i] + r[j] + 13);
          let push = 0;
          if (dist < minSep) {
            push = (minSep - dist) * 0.44;
          } else {
            const t = 1 - (dist - minSep) / Math.max(1, cutoff - minSep);
            push = t * t * 1.6;
          }
          // Linked bodies resist being distorted by passing loose stars.
          let wi = 0.5;
          let wj = 0.5;
          if (isLinked[i] && !isLinked[j]) {
            wi = 0.16;
            wj = 0.84;
          } else if (!isLinked[i] && isLinked[j]) {
            wi = 0.84;
            wj = 0.16;
          }
          fx[i] -= ux * push * wi * 2;
          fy[i] -= uy * push * wi * 2;
          fx[j] += ux * push * wj * 2;
          fy[j] += uy * push * wj * 2;
        }
      }
    }
  }

  // Firm intra-topic link springs preserve short edge lengths and planar structure.
  for (let e = 0; e < work.edges.length; e += 1) {
    const [a, b] = work.edges[e];
    const dx = x[b] - x[a];
    const dy = y[b] - y[a];
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-4) continue;
    const rest = work.edgeRest[e];
    const pull = (dist - rest) * 0.18;
    const px = (dx / dist) * pull;
    const py = (dy / dist) * pull;
    fx[a] += px;
    fy[a] += py;
    fx[b] -= px;
    fy[b] -= py;
  }

  const cool = 1 - (work.iter / RELAX_ITERATIONS) * 0.65;
  const maxStep = 15 * cool;
  const hardMaxR = stepRadius * 0.87;

  for (let i = 0; i < n; i += 1) {
    const linked = isLinked[i] === 1;
    // Linked nodes tether closely to their planar body; loose nodes blend gravity + home tether.
    const homePull = linked ? 0.12 : 0.025;
    let dfx = fx[i] + (homeX[i] - x[i]) * homePull;
    let dfy = fy[i] + (homeY[i] - y[i]) * homePull;
    if (!linked) {
      // Gentle inward gravity closes empty holes around linked constellations.
      dfx -= x[i] * 0.008;
      dfy -= y[i] * 0.008;
    }

    const mag = Math.hypot(dfx, dfy);
    if (mag > maxStep && mag > 0) {
      const s = maxStep / mag;
      dfx *= s;
      dfy *= s;
    }
    let nx = x[i] + dfx;
    let ny = y[i] + dfy;
    const radial = Math.hypot(nx, ny);
    if (radial > 0) {
      const contourLim = targetRadius * organicContourFactor(Math.atan2(ny, nx), phase1, phase2);
      if (radial > contourLim) {
        // Soft pull back toward organic contour so boundary stays feathered, not a hard circle.
        const excess = radial - contourLim;
        const pulled = radial - excess * 0.52;
        const s = pulled / radial;
        nx *= s;
        ny *= s;
      }
      const afterR = Math.hypot(nx, ny);
      if (afterR > hardMaxR) {
        const s = hardMaxR / afterR;
        nx *= s;
        ny *= s;
      }
    }
    x[i] = Number.isFinite(nx) ? nx : homeX[i];
    y[i] = Number.isFinite(ny) ? ny : homeY[i];
  }

  work.iter += 1;
}

/**
 * Phase 2: final even-spacing polish guaranteeing closest-5% spacing >= 0.85 * typical
 * without stretching links or violating topic boundaries.
 */
function runTopicPolishPass(work: TopicWork): void {
  const n = work.nodes.length;
  const { x, y, r, isLinked, spacing, stepRadius } = work;

  // Gently reel back any edge stretched beyond 2.45 * spacing before separating close pairs.
  if (work.polishPass < POLISH_PASSES - 2) {
    const maxEdgeLen = spacing * 2.45;
    for (let e = 0; e < work.edges.length; e += 1) {
      const [a, b] = work.edges[e];
      const dx = x[b] - x[a];
      const dy = y[b] - y[a];
      const dist = Math.hypot(dx, dy);
      if (dist <= maxEdgeLen || dist < 1e-4) continue;
      const pull = (dist - maxEdgeLen) * 0.35;
      const ux = dx / dist;
      const uy = dy / dist;
      x[a] += ux * pull;
      y[a] += uy * pull;
      x[b] -= ux * pull;
      y[b] -= uy * pull;
    }
  }

  const targetSep = Math.max(22, spacing * 1.0);
  const { buckets, cellX, cellY } = buildTopicGrid(x, y, n, targetSep * 1.3);

  for (let i = 0; i < n; i += 1) {
    const cx = cellX[i];
    const cy = cellY[i];
    for (let dxC = -1; dxC <= 1; dxC += 1) {
      for (let dyC = -1; dyC <= 1; dyC += 1) {
        const list = buckets.get((cx + dxC + 1024) * 4096 + (cy + dyC + 1024));
        if (!list) continue;
        for (let m = 0; m < list.length; m += 1) {
          const j = list[m];
          if (j <= i) continue;
          const minSep = Math.max(targetSep, r[i] + r[j] + 12);
          const dx = x[j] - x[i];
          const dy = y[j] - y[i];
          const dist = Math.hypot(dx, dy);
          if (dist >= minSep) continue;
          let ux: number;
          let uy: number;
          if (dist < 1e-4) {
            const angle = (i * 2.3999632 + j * 1.1) % (Math.PI * 2);
            ux = Math.cos(angle);
            uy = Math.sin(angle);
          } else {
            ux = dx / dist;
            uy = dy / dist;
          }
          const delta = minSep - dist;
          let wi = 0.5;
          let wj = 0.5;
          if (isLinked[i] && !isLinked[j]) {
            wi = 0.28;
            wj = 0.72;
          } else if (!isLinked[i] && isLinked[j]) {
            wi = 0.72;
            wj = 0.28;
          }
          x[i] -= ux * delta * wi * 0.95;
          y[i] -= uy * delta * wi * 0.95;
          x[j] += ux * delta * wj * 0.95;
          y[j] += uy * delta * wj * 0.95;
        }
      }
    }
  }

  if (work.polishPass < POLISH_PASSES - 1) {
    const hardMaxR = stepRadius * 0.88;
    for (let i = 0; i < n; i += 1) {
      const radial = Math.hypot(x[i], y[i]);
      if (radial > hardMaxR && radial > 0) {
        const s = hardMaxR / radial;
        x[i] *= s;
        y[i] *= s;
      }
    }
  }

  work.polishPass += 1;
  if (work.polishPass >= POLISH_PASSES) {
    // Recenter topic notes to their centroid so topics pack tightly with zero drift.
    let sumX = 0;
    let sumY = 0;
    for (let i = 0; i < n; i += 1) {
      sumX += x[i];
      sumY += y[i];
    }
    const cx = sumX / n;
    const cy = sumY / n;
    const dists: number[] = [];
    let topY = Number.POSITIVE_INFINITY;
    for (let i = 0; i < n; i += 1) {
      x[i] -= cx;
      y[i] -= cy;
      dists.push(Math.hypot(x[i], y[i]));
      if (y[i] - r[i] < topY) topY = y[i] - r[i];
    }
    dists.sort((a, b) => a - b);
    const p98 = dists[Math.min(dists.length - 1, Math.floor(dists.length * 0.98))];
    work.actualRadius = Math.max(20, p98);
    work.topY = Number.isFinite(topY) ? topY : -work.actualRadius;
    work.finished = true;
  }
}

interface PlacedTopicBox {
  x: number;
  y: number;
  packR: number;
  titleX1: number;
  titleY1: number;
  titleX2: number;
  titleY2: number;
}

function rectIntersectsRect(
  ax1: number,
  ay1: number,
  ax2: number,
  ay2: number,
  bx1: number,
  by1: number,
  bx2: number,
  by2: number,
): boolean {
  return ax1 < bx2 && ax2 > bx1 && ay1 < by2 && ay2 > by1;
}

function rectIntersectsCircle(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  cx: number,
  cy: number,
  r: number,
): boolean {
  const closestX = Math.max(x1, Math.min(cx, x2));
  const closestY = Math.max(y1, Math.min(cy, y2));
  const dx = cx - closestX;
  const dy = cy - closestY;
  return dx * dx + dy * dy < r * r;
}

/**
 * Owner decision (2026-12-31): incremental deterministic landscape-gravity packing.
 * Each topic takes the room it needs (quantized by stepRadius), and is pulled toward
 * the centre with landscape aspect gravity until it nearly touches placed topics,
 * keeping clean headroom for its title so titles never touch dots or other titles.
 * Adding a new topic moves no existing topic; growing inside a step moves no other topic.
 */
function packTopics(works: TopicWork[], allEdges: readonly GraphEdge[]): MapLayout {
  const placed: PlacedTopicBox[] = [];
  const centers = new Map<string, [number, number]>();

  const titleHalfWidth = (w: TopicWork, packR: number): number => {
    const est = Math.max(76, w.name.length * 9.5 + 24);
    return Math.min(Math.max(packR * 1.12, 92), est);
  };

  const makeBox = (cx: number, cy: number, packR: number, halfW: number): PlacedTopicBox => ({
    x: cx,
    y: cy,
    packR,
    titleX1: cx - halfW,
    titleY1: cy - packR - TOPIC_TITLE_HEADROOM,
    titleX2: cx + halfW,
    titleY2: cy - packR - 4,
  });

  const isValidCandidate = (cand: PlacedTopicBox): boolean => {
    for (let m = 0; m < placed.length; m += 1) {
      const other = placed[m];
      const minD = cand.packR + other.packR + TOPIC_PAD;
      const dx = cand.x - other.x;
      const dy = cand.y - other.y;
      if (dx * dx + dy * dy < (minD - 0.5) * (minD - 0.5)) return false;

      // Candidate's title must not touch other's dots or title.
      if (
        rectIntersectsCircle(
          cand.titleX1,
          cand.titleY1,
          cand.titleX2,
          cand.titleY2,
          other.x,
          other.y,
          other.packR + 4,
        )
      ) {
        return false;
      }
      if (
        rectIntersectsRect(
          cand.titleX1,
          cand.titleY1,
          cand.titleX2,
          cand.titleY2,
          other.titleX1,
          other.titleY1,
          other.titleX2,
          other.titleY2,
        )
      ) {
        return false;
      }
      // Other's title must not touch candidate's dots.
      if (
        rectIntersectsCircle(
          other.titleX1,
          other.titleY1,
          other.titleX2,
          other.titleY2,
          cand.x,
          cand.y,
          cand.packR + 4,
        )
      ) {
        return false;
      }
    }
    return true;
  };

  const gravityScore = (cx: number, cy: number): number => {
    const gx = cx / GRAVITY_ASPECT;
    return gx * gx + cy * cy;
  };

  for (let i = 0; i < works.length; i += 1) {
    const w = works[i];
    const packR = w.stepRadius * TOPIC_PACK_SCALE;
    const halfW = titleHalfWidth(w, packR);

    if (placed.length === 0) {
      const first = makeBox(0, 0, packR, halfW);
      placed.push(first);
      centers.set(w.slug, [0, 0]);
      continue;
    }

    const candidates: Array<[number, number]> = [];
    // 1. Exact circle-circle tangent points for pairs of placed topics.
    for (let j = 0; j < placed.length; j += 1) {
      const a = placed[j];
      const r1 = a.packR + packR + TOPIC_PAD;
      for (let k = j + 1; k < placed.length; k += 1) {
        const b = placed[k];
        const r2 = b.packR + packR + TOPIC_PAD;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy);
        if (d < 1e-4 || d > r1 + r2 || d < Math.abs(r1 - r2)) continue;
        const ex = dx / d;
        const ey = dy / d;
        const along = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
        const h2 = r1 * r1 - along * along;
        if (h2 < 0) continue;
        const h = Math.sqrt(h2);
        const mx = a.x + ex * along;
        const my = a.y + ey * along;
        candidates.push([mx - ey * h, my + ex * h]);
        if (h > 1e-4) candidates.push([mx + ey * h, my - ex * h]);
      }
    }

    // 2. Angular samples around every placed topic (tight ring + title-cleared vertical ring).
    const samples = 48;
    for (let j = 0; j < placed.length; j += 1) {
      const a = placed[j];
      const rTight = a.packR + packR + TOPIC_PAD;
      const rTitle = rTight + TOPIC_TITLE_HEADROOM + 4;
      for (let s = 0; s < samples; s += 1) {
        const theta = (s * Math.PI * 2) / samples;
        const ct = Math.cos(theta);
        const st = Math.sin(theta);
        candidates.push([a.x + ct * rTight, a.y + st * rTight]);
        // Vertical / near-vertical slots also test title-headroom clearance.
        if (Math.abs(st) > 0.55) {
          candidates.push([a.x + ct * rTitle, a.y + st * rTitle]);
        }
      }
    }

    let bestBox: PlacedTopicBox | null = null;
    let bestScore = Number.POSITIVE_INFINITY;

    for (let c = 0; c < candidates.length; c += 1) {
      const [cx, cy] = candidates[c];
      const cand = makeBox(cx, cy, packR, halfW);
      if (!isValidCandidate(cand)) continue;
      const score = gravityScore(cx, cy);
      if (
        bestBox === null ||
        score < bestScore - 1e-3 ||
        (Math.abs(score - bestScore) <= 1e-3 &&
          (Math.abs(cy) < Math.abs(bestBox.y) - 1e-3 ||
            (Math.abs(Math.abs(cy) - Math.abs(bestBox.y)) <= 1e-3 && cx < bestBox.x)))
      ) {
        bestBox = cand;
        bestScore = score;
      }
    }

    if (!bestBox) {
      // Fallback: place to the right of the rightmost placed topic.
      let maxRight = 0;
      for (const p of placed) {
        if (p.x + p.packR > maxRight) maxRight = p.x + p.packR;
      }
      bestBox = makeBox(maxRight + packR + TOPIC_PAD + 8, 0, packR, halfW);
    }

    placed.push(bestBox);
    centers.set(w.slug, [bestBox.x, bestBox.y]);
  }

  const nodes: LayoutNode[] = [];
  const nodeByKey = new Map<string, LayoutNode>();
  const topics: LayoutTopic[] = [];
  const topicBySlug = new Map<string, LayoutTopic>();

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const w of works) {
    const [cx, cy] = centers.get(w.slug) ?? [0, 0];
    let topWorldY = Number.POSITIVE_INFINITY;
    let bottomWorldY = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < w.nodes.length; i += 1) {
      const src = w.nodes[i];
      const wx = Math.round((cx + w.x[i]) * 100) / 100;
      const wy = Math.round((cy + w.y[i]) * 100) / 100;
      const r = w.r[i];
      if (wy - r < topWorldY) topWorldY = wy - r;
      if (wy + r > bottomWorldY) bottomWorldY = wy + r;
      const placedNode: LayoutNode = {
        index: nodes.length,
        key: src.key,
        topicSlug: src.topic_slug,
        topicName: src.topic_name,
        kind: src.kind,
        title: src.title,
        status: src.status,
        degree: src.degree,
        x: wx,
        y: wy,
        r,
      };
      nodes.push(placedNode);
      nodeByKey.set(placedNode.key, placedNode);
      if (wx - r < minX) minX = wx - r;
      if (wx + r > maxX) maxX = wx + r;
      if (wy - r < minY) minY = wy - r;
      if (wy + r > maxY) maxY = wy + r;
    }

    const topicTopY = Number.isFinite(topWorldY) ? topWorldY : cy - w.actualRadius;
    const topicBottomY = Number.isFinite(bottomWorldY) ? bottomWorldY : cy + w.actualRadius;
    const topic: LayoutTopic = {
      slug: w.slug,
      name: w.name,
      activeCount: w.activeCount,
      drawnCount: w.nodes.length,
      x: Math.round(cx * 100) / 100,
      y: Math.round(cy * 100) / 100,
      radius: Math.round(w.actualRadius * 100) / 100,
      topY: Math.round(topicTopY * 100) / 100,
      bottomY: Math.round(topicBottomY * 100) / 100,
      stepRadius: w.stepRadius,
    };
    topics.push(topic);
    topicBySlug.set(topic.slug, topic);
    // Include title headroom in map bounds so fitAll never clips top topic titles.
    if (topicTopY - TOPIC_TITLE_HEADROOM < minY) minY = topicTopY - TOPIC_TITLE_HEADROOM;
  }

  // Sort edges by Decision 13 priority: maxDegree DESC, then key ASC.
  const edges: LayoutEdge[] = [];
  for (const edge of allEdges) {
    const from = nodeByKey.get(edge.from_key);
    const to = nodeByKey.get(edge.to_key);
    if (!from || !to) continue;
    edges.push({
      index: 0,
      fromIndex: from.index,
      toIndex: to.index,
      fromKey: edge.from_key,
      toKey: edge.to_key,
      rel: edge.rel,
      maxDegree: Math.max(from.degree, to.degree),
    });
  }
  edges.sort(
    (a, b) =>
      b.maxDegree - a.maxDegree ||
      compareCodeUnits(a.fromKey, b.fromKey) ||
      compareCodeUnits(a.rel, b.rel) ||
      compareCodeUnits(a.toKey, b.toKey),
  );
  const edgesByNode: number[][] = Array.from({ length: nodes.length }, () => []);
  for (let i = 0; i < edges.length; i += 1) {
    edges[i].index = i;
    edgesByNode[edges[i].fromIndex].push(i);
    if (edges[i].toIndex !== edges[i].fromIndex) {
      edgesByNode[edges[i].toIndex].push(i);
    }
  }

  if (!Number.isFinite(minX)) {
    minX = -100;
    minY = -100;
    maxX = 100;
    maxY = 100;
  }

  return {
    nodes,
    nodeByKey,
    edges,
    edgesByNode,
    topics,
    topicBySlug,
    bounds: { minX, minY, maxX, maxY },
  };
}

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

/**
 * Create a resumable, deterministic layout job (Decision 5, 6, 7 + 2026-12-31 gravity update).
 * Call `step(8)` in slices until it returns `true`, then read `result()`.
 */
export function createLayoutJob(graph: ConstellationGraph): LayoutJob {
  const groups = new Map<string, GraphNode[]>();
  for (const node of graph.nodes) {
    let list = groups.get(node.topic_slug);
    if (!list) {
      list = [];
      groups.set(node.topic_slug, list);
    }
    list.push(node);
  }

  const activeCountBySlug = new Map<string, { name: string; count: number }>();
  for (const t of graph.topics) {
    activeCountBySlug.set(t.slug, { name: t.name, count: t.node_count });
  }

  // Follow backend publication order (`topic_order`), then any extra slugs sorted.
  const orderedSlugs: string[] = [];
  const seen = new Set<string>();
  for (const slug of graph.topic_order) {
    if (groups.has(slug) && !seen.has(slug)) {
      seen.add(slug);
      orderedSlugs.push(slug);
    }
  }
  const remainder = [...groups.keys()].filter((s) => !seen.has(s)).sort(compareCodeUnits);
  orderedSlugs.push(...remainder);

  const works: TopicWork[] = orderedSlugs.map((slug) => {
    const rawNodes = groups.get(slug) ?? [];
    const meta = activeCountBySlug.get(slug);
    const activeCount =
      meta?.count ?? rawNodes.filter((n) => n.status === "active").length;
    const name = meta?.name ?? rawNodes[0]?.topic_name ?? slug;
    return createTopicWork(slug, name, activeCount, rawNodes, graph.edges);
  });

  const totalSteps = Math.max(
    1,
    works.reduce((sum, w) => sum + (w.finished ? 0 : 1 + RELAX_ITERATIONS + POLISH_PASSES), 0),
  );
  let completedSteps = 0;
  let topicCursor = 0;
  let finishedResult: MapLayout | null = null;

  function finishIfReady(): boolean {
    while (topicCursor < works.length && works[topicCursor].finished) {
      topicCursor += 1;
    }
    if (topicCursor >= works.length) {
      if (!finishedResult) {
        finishedResult = packTopics(works, graph.edges);
      }
      return true;
    }
    return false;
  }

  finishIfReady();

  return {
    get done() {
      return finishedResult !== null;
    },
    get progress() {
      return finishedResult !== null ? 1 : Math.min(0.99, completedSteps / totalSteps);
    },
    result() {
      return finishedResult;
    },
    step(budgetMs = 8): boolean {
      if (finishedResult !== null) return true;
      const limit = Math.max(1, budgetMs);
      const started = nowMs();
      let didOne = false;
      while (!finishIfReady()) {
        if (didOne && nowMs() - started >= limit) break;
        const work = works[topicCursor];
        if (!work.initialized) {
          initializeTopicBodies(work);
        } else if (work.iter < RELAX_ITERATIONS) {
          runTopicRelaxIteration(work);
        } else {
          runTopicPolishPass(work);
        }
        completedSteps += 1;
        didOne = true;
      }
      return finishedResult !== null;
    },
    runToCompletion(): MapLayout {
      while (!this.step(10_000)) {
        // continue until complete
      }
      return finishedResult!;
    },
  };
}

/** Synchronous convenience wrapper over `createLayoutJob`. */
export function computeMapLayout(graph: ConstellationGraph): MapLayout {
  return createLayoutJob(graph).runToCompletion();
}
