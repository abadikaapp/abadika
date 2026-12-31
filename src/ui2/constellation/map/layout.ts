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
  /** Radius encompassing the topic's placed nodes. */
  radius: number;
  /** Quantized base radius (1.5x steps). */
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

const BASE_STEP_RADIUS = 60;
const STEP_FACTOR = 1.5;
const HUGE_TOPIC_THRESHOLD = 500;
const TOPIC_VISUAL_SCALE = 1.18;
const TOPIC_LABEL_PAD = 36;
const TOPIC_GAP = 48;
const SIM_ITERATIONS = 44;
const OVERLAP_PASSES = 4;
const REPULSION_CUTOFF = 52;
const LINK_REST_LENGTH = 42;
const LINK_STRENGTH = 0.032;
const HOME_PULL = 0.08;
const MIN_SEPARATION_PAD = 13;
const MAX_GRID_CELLS_PER_AXIS = 64;
const SQRT3_OVER_2 = Math.sqrt(3) / 2;

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Deterministic 32-bit FNV-1a hash with an optional salt byte. */
function hash32(text: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  // Final avalanche mix (Murmur3 fmix32)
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

/** World-unit dot radius from visible link degree: 4.5..11. */
export function nodeRadius(degree: number): number {
  const safe = Number.isFinite(degree) && degree > 0 ? degree : 0;
  return Math.round((4.5 + Math.min(6.5, Math.sqrt(safe) * 1.8)) * 100) / 100;
}

/** Quantized topic radius in 1.5x steps so small additions stay in the same step. */
export function topicStepRadius(count: number): number {
  const n = Math.max(1, Math.floor(count));
  const raw = Math.max(BASE_STEP_RADIUS, 38 * Math.sqrt(n));
  let step = BASE_STEP_RADIUS;
  while (step < raw) step *= STEP_FACTOR;
  return Math.round(step * 100) / 100;
}

/** Deterministic hex-spiral axial coordinates (q, r) for index k >= 0. */
function hexSpiralAxial(index: number): [number, number] {
  if (index <= 0) return [0, 0];
  // Ring m holds 6 * m cells; cumulative cells through ring m is 1 + 3*m*(m+1).
  let ring = 1;
  let before = 1;
  while (before + 6 * ring <= index) {
    before += 6 * ring;
    ring += 1;
  }
  const offset = index - before;
  const side = Math.floor(offset / ring);
  const pos = offset % ring;
  // Six hex directions walking around ring `ring` starting from (-ring, ring).
  const dirs: ReadonlyArray<[number, number]> = [
    [1, 0],
    [1, -1],
    [0, -1],
    [-1, 0],
    [-1, 1],
    [0, 1],
  ];
  let q = -ring;
  let r = ring;
  for (let s = 0; s < side; s += 1) {
    q += dirs[s][0] * ring;
    r += dirs[s][1] * ring;
  }
  q += dirs[side][0] * pos;
  r += dirs[side][1] * pos;
  return [q, r];
}

function hexSpiralCenter(index: number, spacing: number): [number, number] {
  const [q, r] = hexSpiralAxial(index);
  return [spacing * (q + r * 0.5), spacing * (r * SQRT3_OVER_2)];
}

interface TopicWork {
  slug: string;
  name: string;
  activeCount: number;
  nodes: GraphNode[];
  edges: Array<[number, number]>;
  stepRadius: number;
  homeX: Float64Array;
  homeY: Float64Array;
  x: Float64Array;
  y: Float64Array;
  r: Float64Array;
  fx: Float64Array;
  fy: Float64Array;
  iter: number;
  overlapPass: number;
  finished: boolean;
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
  const homeX = new Float64Array(n);
  const homeY = new Float64Array(n);
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const r = new Float64Array(n);
  const indexByKey = new Map<string, number>();

  for (let i = 0; i < n; i += 1) {
    const node = nodes[i];
    indexByKey.set(node.key, i);
    r[i] = nodeRadius(node.degree);
    if (n === 1) {
      homeX[i] = 0;
      homeY[i] = 0;
    } else {
      const [h1, h2] = keyHashPair(node.key);
      const angle = h1 * Math.PI * 2;
      const dist = Math.sqrt(0.06 + 0.86 * h2) * stepRadius;
      homeX[i] = Math.cos(angle) * dist;
      homeY[i] = Math.sin(angle) * dist;
    }
    x[i] = homeX[i];
    y[i] = homeY[i];
  }

  // Intra-topic undirected edge list sorted deterministically.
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
    stepRadius,
    homeX,
    homeY,
    x,
    y,
    r,
    fx: new Float64Array(n),
    fy: new Float64Array(n),
    iter: 0,
    overlapPass: 0,
    finished: n <= 1,
  };
}

/** Run one force-layout iteration on a single topic using a bounded spatial grid. */
function runTopicForceIteration(work: TopicWork): void {
  const n = work.nodes.length;
  if (n <= 1) {
    work.finished = true;
    return;
  }
  const { x, y, r, fx, fy, homeX, homeY, stepRadius } = work;
  fx.fill(0);
  fy.fill(0);

  // Guard grid dimensions against any distant outlier (Decision 7).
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
  const cellSize = Math.max(REPULSION_CUTOFF, span / MAX_GRID_CELLS_PER_AXIS);
  const invCell = 1 / cellSize;

  // Spatial hash buckets using integer cell keys.
  const buckets = new Map<number, number[]>();
  const cellX = new Int32Array(n);
  const cellY = new Int32Array(n);
  const keyOf = (cx: number, cy: number): number => (cx + 1024) * 4096 + (cy + 1024);

  for (let i = 0; i < n; i += 1) {
    const cx = Math.floor((x[i] - minX) * invCell);
    const cy = Math.floor((y[i] - minY) * invCell);
    cellX[i] = cx;
    cellY[i] = cy;
    const k = keyOf(cx, cy);
    let list = buckets.get(k);
    if (!list) {
      list = [];
      buckets.set(k, list);
    }
    list.push(i);
  }

  const cutoff2 = REPULSION_CUTOFF * REPULSION_CUTOFF;
  for (let i = 0; i < n; i += 1) {
    const cx = cellX[i];
    const cy = cellY[i];
    for (let dxCell = -1; dxCell <= 1; dxCell += 1) {
      for (let dyCell = -1; dyCell <= 1; dyCell += 1) {
        const list = buckets.get(keyOf(cx + dxCell, cy + dyCell));
        if (!list) continue;
        for (let m = 0; m < list.length; m += 1) {
          const j = list[m];
          if (j <= i) continue;
          let dx = x[j] - x[i];
          let dy = y[j] - y[i];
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
          const minSep = r[i] + r[j] + MIN_SEPARATION_PAD;
          let push = 0;
          if (dist < minSep) {
            push = (minSep - dist) * 0.55;
          } else {
            const t = 1 - (dist - minSep) / Math.max(1, REPULSION_CUTOFF - minSep);
            push = t * t * 1.4;
          }
          const px = ux * push;
          const py = uy * push;
          fx[i] -= px;
          fy[i] -= py;
          fx[j] += px;
          fy[j] += py;
        }
      }
    }
  }

  // Intra-topic link attraction.
  for (let e = 0; e < work.edges.length; e += 1) {
    const [a, b] = work.edges[e];
    const dx = x[b] - x[a];
    const dy = y[b] - y[a];
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-4) continue;
    const pull = (dist - LINK_REST_LENGTH) * LINK_STRENGTH;
    const px = (dx / dist) * pull;
    const py = (dy / dist) * pull;
    fx[a] += px;
    fy[a] += py;
    fx[b] -= px;
    fy[b] -= py;
  }

  // Weak pull back to hashed home + cooling step + soft containment.
  const alpha = 1 - (work.iter / SIM_ITERATIONS) * 0.72;
  const maxStep = 14 * alpha;
  const maxDist = stepRadius * TOPIC_VISUAL_SCALE;

  for (let i = 0; i < n; i += 1) {
    let dfx = fx[i] + (homeX[i] - x[i]) * HOME_PULL;
    let dfy = fy[i] + (homeY[i] - y[i]) * HOME_PULL;
    const mag = Math.hypot(dfx, dfy);
    if (mag > maxStep && mag > 0) {
      const s = maxStep / mag;
      dfx *= s;
      dfy *= s;
    }
    let nx = x[i] + dfx;
    let ny = y[i] + dfy;
    const radial = Math.hypot(nx, ny);
    if (radial > maxDist && radial > 0) {
      const clampScale = maxDist / radial;
      nx *= clampScale;
      ny *= clampScale;
    }
    x[i] = Number.isFinite(nx) ? nx : homeX[i];
    y[i] = Number.isFinite(ny) ? ny : homeY[i];
  }

  work.iter += 1;
}

/** Final overlap-only pass so no two dots ever touch or sit < 20 units apart. */
function runTopicOverlapPass(work: TopicWork): void {
  const n = work.nodes.length;
  if (n <= 1) {
    work.finished = true;
    return;
  }
  const { x, y, r, stepRadius } = work;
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
  const cellSize = Math.max(REPULSION_CUTOFF, span / MAX_GRID_CELLS_PER_AXIS);
  const invCell = 1 / cellSize;
  const buckets = new Map<number, number[]>();
  const cellX = new Int32Array(n);
  const cellY = new Int32Array(n);
  const keyOf = (cx: number, cy: number): number => (cx + 1024) * 4096 + (cy + 1024);

  for (let i = 0; i < n; i += 1) {
    const cx = Math.floor((x[i] - minX) * invCell);
    const cy = Math.floor((y[i] - minY) * invCell);
    cellX[i] = cx;
    cellY[i] = cy;
    const k = keyOf(cx, cy);
    let list = buckets.get(k);
    if (!list) {
      list = [];
      buckets.set(k, list);
    }
    list.push(i);
  }

  const maxDist = stepRadius * TOPIC_VISUAL_SCALE;
  for (let i = 0; i < n; i += 1) {
    const cx = cellX[i];
    const cy = cellY[i];
    for (let dxCell = -1; dxCell <= 1; dxCell += 1) {
      for (let dyCell = -1; dyCell <= 1; dyCell += 1) {
        const list = buckets.get(keyOf(cx + dxCell, cy + dyCell));
        if (!list) continue;
        for (let m = 0; m < list.length; m += 1) {
          const j = list[m];
          if (j <= i) continue;
          const minSep = Math.max(21, r[i] + r[j] + 11);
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
          const shift = (minSep - dist) * 0.52;
          x[i] -= ux * shift;
          y[i] -= uy * shift;
          x[j] += ux * shift;
          y[j] += uy * shift;
        }
      }
    }
  }

  for (let i = 0; i < n; i += 1) {
    const radial = Math.hypot(x[i], y[i]);
    if (radial > maxDist && radial > 0) {
      const s = maxDist / radial;
      x[i] *= s;
      y[i] *= s;
    }
  }

  work.overlapPass += 1;
  if (work.overlapPass >= OVERLAP_PASSES) {
    work.finished = true;
  }
}

/** Assemble finished topics into non-overlapping places in publication order. */
function packTopics(works: TopicWork[], allEdges: readonly GraphEdge[]): MapLayout {
  const regular = works.filter((w) => w.nodes.length <= HUGE_TOPIC_THRESHOLD);
  const huge = works.filter((w) => w.nodes.length > HUGE_TOPIC_THRESHOLD);

  const centers = new Map<string, [number, number]>();

  let innerOuterR = 0;
  if (regular.length > 0) {
    let maxRegularPlace = 0;
    for (const w of regular) {
      const placeR = w.stepRadius * TOPIC_VISUAL_SCALE + TOPIC_LABEL_PAD;
      if (placeR > maxRegularPlace) maxRegularPlace = placeR;
    }
    const spacing = maxRegularPlace * 2 + TOPIC_GAP;
    regular.forEach((w, index) => {
      const [cx, cy] = hexSpiralCenter(index, spacing);
      centers.set(w.slug, [cx, cy]);
      const dist = Math.hypot(cx, cy) + maxRegularPlace;
      if (dist > innerOuterR) innerOuterR = dist;
    });
  }

  if (huge.length > 0) {
    let maxHugePlace = 0;
    for (const w of huge) {
      const placeR = w.stepRadius * TOPIC_VISUAL_SCALE + TOPIC_LABEL_PAD;
      if (placeR > maxHugePlace) maxHugePlace = placeR;
    }
    if (regular.length === 0) {
      const spacing = maxHugePlace * 2 + TOPIC_GAP;
      huge.forEach((w, index) => {
        centers.set(w.slug, hexSpiralCenter(index, spacing));
      });
    } else {
      // Section 8: put >500-note topics around the outside in publication order.
      const chordNeeded = maxHugePlace * 2 + TOPIC_GAP;
      const minRingForCount =
        huge.length <= 1 ? 0 : chordNeeded / (2 * Math.sin(Math.PI / huge.length));
      const outerRingR = Math.max(innerOuterR + maxHugePlace + TOPIC_GAP, minRingForCount);
      huge.forEach((w, index) => {
        const angle = (index / huge.length) * Math.PI * 2;
        centers.set(w.slug, [Math.cos(angle) * outerRingR, Math.sin(angle) * outerRingR]);
      });
    }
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
    let maxNodeDist = 0;
    for (let i = 0; i < w.nodes.length; i += 1) {
      const src = w.nodes[i];
      const wx = Math.round((cx + w.x[i]) * 100) / 100;
      const wy = Math.round((cy + w.y[i]) * 100) / 100;
      const r = w.r[i];
      const dist = Math.hypot(w.x[i], w.y[i]) + r;
      if (dist > maxNodeDist) maxNodeDist = dist;
      const placed: LayoutNode = {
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
      nodes.push(placed);
      nodeByKey.set(placed.key, placed);
      if (wx - r < minX) minX = wx - r;
      if (wx + r > maxX) maxX = wx + r;
      if (wy - r < minY) minY = wy - r;
      if (wy + r > maxY) maxY = wy + r;
    }
    const visualRadius = Math.max(w.stepRadius * 0.7, maxNodeDist + 14);
    const topic: LayoutTopic = {
      slug: w.slug,
      name: w.name,
      activeCount: w.activeCount,
      drawnCount: w.nodes.length,
      x: Math.round(cx * 100) / 100,
      y: Math.round(cy * 100) / 100,
      radius: Math.round(visualRadius * 100) / 100,
      stepRadius: w.stepRadius,
    };
    topics.push(topic);
    topicBySlug.set(topic.slug, topic);
    if (cx - visualRadius < minX) minX = cx - visualRadius;
    if (cx + visualRadius > maxX) maxX = cx + visualRadius;
    if (cy - visualRadius - TOPIC_LABEL_PAD < minY) minY = cy - visualRadius - TOPIC_LABEL_PAD;
    if (cy + visualRadius > maxY) maxY = cy + visualRadius;
  }

  // Sort edges by Decision 13 fallback priority: maxDegree DESC, then key ASC.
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
 * Create a resumable, deterministic layout job (Decision 5, 6, 7).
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
    works.reduce((sum, w) => sum + (w.finished ? 0 : SIM_ITERATIONS + OVERLAP_PASSES), 0),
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

  // Empty or all-singleton graphs finish immediately.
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
        if (work.iter < SIM_ITERATIONS) {
          runTopicForceIteration(work);
        } else {
          runTopicOverlapPass(work);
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
