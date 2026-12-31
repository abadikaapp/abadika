import assert from "node:assert/strict";
import test from "node:test";
import type { ConstellationGraph, CuratedKind, GraphEdge, GraphNode } from "../src/ui2/constellation/types.js";
import {
  computeMapLayout,
  createLayoutJob,
  topicStepRadius,
  type MapLayout,
} from "../src/ui2/constellation/map/layout.js";
import {
  computeZoomLimits,
  fitBounds,
  panByScreen,
  screenToWorld,
  worldToScreen,
  zoomAtPoint,
} from "../src/ui2/constellation/map/camera.js";
import { boxesIntersect, placeLabels } from "../src/ui2/constellation/map/label-placement.js";
import { createPickIndex, pickNodeAtScreen, pickTopicAtScreen } from "../src/ui2/constellation/map/pick.js";
import { computeVisibility } from "../src/ui2/constellation/map/visibility.js";

const KINDS: CuratedKind[] = ["fact", "decision", "concept", "task", "question", "entity", "event", "artifact"];

function makeSyntheticGraph(
  topicSizes: Array<{ slug: string; name: string; count: number }>,
  linksPerTopicRatio = 0.35,
): ConstellationGraph {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const topics = topicSizes.map((t) => ({
    slug: t.slug,
    name: t.name,
    is_project: false,
    node_count: t.count,
  }));
  const degreeByKey = new Map<string, number>();

  for (const t of topicSizes) {
    const topicKeys: string[] = [];
    for (let i = 0; i < t.count; i += 1) {
      const kind = KINDS[i % KINDS.length];
      const key = `${t.slug}/${kind}/note-${String(i).padStart(4, "0")}`;
      topicKeys.push(key);
      nodes.push({
        key,
        topic_slug: t.slug,
        topic_name: t.name,
        kind,
        title: `${t.name} note ${i}`,
        summary: `Summary ${i}`,
        status: i % 15 === 14 ? "superseded" : "active",
        degree: 0,
      });
    }
    // Deterministic incremental edges: each new note i links only to earlier notes
    // so adding notes preserves all existing links in the topic.
    const threshold = Math.round(linksPerTopicRatio * 100);
    for (let i = 1; i < t.count; i += 1) {
      if ((i * 37) % 100 >= threshold) continue;
      // Cluster around hubs + nearby notes to resemble real curated topics.
      const target = i % 3 === 0 ? (i % Math.min(8, i)) : (i * 7) % i;
      const from = topicKeys[i];
      const to = topicKeys[target];
      edges.push({
        from_key: from,
        rel: i % 9 === 0 ? "supersedes" : i % 3 === 0 ? "depends_on" : "related_to",
        to_key: to,
      });
      degreeByKey.set(from, (degreeByKey.get(from) ?? 0) + 1);
      degreeByKey.set(to, (degreeByKey.get(to) ?? 0) + 1);
    }
  }
  for (const node of nodes) {
    node.degree = degreeByKey.get(node.key) ?? 0;
  }
  return {
    topics,
    topics_truncated: false,
    topic_order: topicSizes.map((t) => t.slug),
    nodes,
    edges,
    nodes_truncated: false,
    edges_truncated: false,
    truncated: false,
    store_empty: nodes.length === 0,
  };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return sorted[idx];
}

test("layout is deterministic for identical and shuffled input, and resumable slices match", () => {
  const graph = makeSyntheticGraph([
    { slug: "alpha", name: "Alpha", count: 45 },
    { slug: "beta", name: "Beta", count: 30 },
    { slug: "gamma", name: "Gamma", count: 18 },
  ]);
  const a = computeMapLayout(graph);

  // Reverse nodes and edges to simulate arbitrary input order.
  const shuffled: ConstellationGraph = {
    ...graph,
    nodes: [...graph.nodes].reverse(),
    edges: [...graph.edges].reverse(),
  };
  const b = computeMapLayout(shuffled);

  assert.equal(a.nodes.length, b.nodes.length);
  for (let i = 0; i < a.nodes.length; i += 1) {
    assert.equal(a.nodes[i].key, b.nodes[i].key);
    assert.equal(a.nodes[i].x, b.nodes[i].x);
    assert.equal(a.nodes[i].y, b.nodes[i].y);
    assert.equal(a.nodes[i].r, b.nodes[i].r);
  }

  // Resumable slices (small 1 ms budget) produce the exact same coordinates.
  const job = createLayoutJob(graph);
  let steps = 0;
  while (!job.done) {
    job.step(1);
    steps += 1;
    assert.ok(steps < 5000, "layout job must terminate");
  }
  const c = job.result()!;
  assert.equal(c.nodes.length, a.nodes.length);
  for (let i = 0; i < a.nodes.length; i += 1) {
    assert.equal(c.nodes[i].x, a.nodes[i].x);
    assert.equal(c.nodes[i].y, a.nodes[i].y);
  }
});

test("adding 1 and 10 notes to a topic of 80+ meets Section 6 stability and minimum spacing targets", () => {
  // Base 80 notes stays in the same 1.5x radius step through 90 notes (step covers 64..143).
  assert.equal(topicStepRadius(80), topicStepRadius(90));
  const base = makeSyntheticGraph([{ slug: "work", name: "Work", count: 80 }], 0.4);
  const plus1 = makeSyntheticGraph([{ slug: "work", name: "Work", count: 81 }], 0.4);
  const plus10 = makeSyntheticGraph([{ slug: "work", name: "Work", count: 90 }], 0.4);

  const lBase = computeMapLayout(base);
  const l1 = computeMapLayout(plus1);
  const l10 = computeMapLayout(plus10);
  const radius = lBase.topics[0].stepRadius;

  const measureShifts = (after: MapLayout) => {
    const shifts: number[] = [];
    for (const node of lBase.nodes) {
      const next = after.nodeByKey.get(node.key)!;
      shifts.push(Math.hypot(next.x - node.x, next.y - node.y) / radius);
    }
    shifts.sort((x, y) => x - y);
    return { median: percentile(shifts, 0.5), p95: percentile(shifts, 0.95) };
  };

  const s1 = measureShifts(l1);
  const s10 = measureShifts(l10);
  assert.ok(s1.median <= 0.02, `1 note added median shift ${(s1.median * 100).toFixed(2)}% > 2%`);
  assert.ok(s1.p95 <= 0.10, `1 note added p95 shift ${(s1.p95 * 100).toFixed(2)}% > 10%`);
  assert.ok(s10.median <= 0.04, `10 notes added median shift ${(s10.median * 100).toFixed(2)}% > 4%`);
  assert.ok(s10.p95 <= 0.20, `10 notes added p95 shift ${(s10.p95 * 100).toFixed(2)}% > 20%`);

  // Closest two notes in the topic are at least 20 world units apart.
  let minPairDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < lBase.nodes.length; i += 1) {
    for (let j = i + 1; j < lBase.nodes.length; j += 1) {
      const d = Math.hypot(
        lBase.nodes[i].x - lBase.nodes[j].x,
        lBase.nodes[i].y - lBase.nodes[j].y,
      );
      if (d < minPairDist) minPairDist = d;
    }
  }
  assert.ok(minPairDist >= 20, `closest pair ${minPairDist.toFixed(2)} < 20 units`);
});

test("topic areas never overlap, and adding or growing a smaller topic moves no other topic", () => {
  const ten = makeSyntheticGraph([
    { slug: "t0", name: "T0", count: 220 },
    { slug: "t1", name: "T1", count: 140 },
    { slug: "t2", name: "T2", count: 110 },
    { slug: "t3", name: "T3", count: 95 },
    { slug: "t4", name: "T4", count: 80 },
    { slug: "t5", name: "T5", count: 60 },
    { slug: "t6", name: "T6", count: 40 },
    { slug: "t7", name: "T7", count: 25 },
    { slug: "t8", name: "T8", count: 15 },
    { slug: "t9", name: "T9", count: 10 },
  ]);
  const lTen = computeMapLayout(ten);

  // Pairwise non-overlap check across all topic areas.
  for (let i = 0; i < lTen.topics.length; i += 1) {
    for (let j = i + 1; j < lTen.topics.length; j += 1) {
      const a = lTen.topics[i];
      const b = lTen.topics[j];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      assert.ok(d > a.radius + b.radius, `topics ${a.slug} and ${b.slug} overlap (${d} <= ${a.radius + b.radius})`);
    }
  }

  // Adding an 11th topic moves ZERO existing topics.
  const eleven = makeSyntheticGraph([
    { slug: "t0", name: "T0", count: 220 },
    { slug: "t1", name: "T1", count: 140 },
    { slug: "t2", name: "T2", count: 110 },
    { slug: "t3", name: "T3", count: 95 },
    { slug: "t4", name: "T4", count: 80 },
    { slug: "t5", name: "T5", count: 60 },
    { slug: "t6", name: "T6", count: 40 },
    { slug: "t7", name: "T7", count: 25 },
    { slug: "t8", name: "T8", count: 15 },
    { slug: "t9", name: "T9", count: 10 },
    { slug: "t10", name: "T10", count: 50 },
  ]);
  const lEleven = computeMapLayout(eleven);
  for (const prev of lTen.topics) {
    const next = lEleven.topicBySlug.get(prev.slug)!;
    assert.equal(next.x, prev.x, `topic ${prev.slug} moved X when a new topic was added`);
    assert.equal(next.y, prev.y, `topic ${prev.slug} moved Y when a new topic was added`);
  }

  // Growing a smaller topic (t9: 10 -> 180, still <= t0's step) moves ZERO other topics.
  const grown = makeSyntheticGraph([
    { slug: "t0", name: "T0", count: 220 },
    { slug: "t1", name: "T1", count: 140 },
    { slug: "t2", name: "T2", count: 110 },
    { slug: "t3", name: "T3", count: 95 },
    { slug: "t4", name: "T4", count: 80 },
    { slug: "t5", name: "T5", count: 60 },
    { slug: "t6", name: "T6", count: 40 },
    { slug: "t7", name: "T7", count: 25 },
    { slug: "t8", name: "T8", count: 15 },
    { slug: "t9", name: "T9", count: 180 },
  ]);
  const lGrown = computeMapLayout(grown);
  for (const prev of lTen.topics) {
    const next = lGrown.topicBySlug.get(prev.slug)!;
    assert.equal(next.x, prev.x, `topic ${prev.slug} moved X when t9 grew`);
    assert.equal(next.y, prev.y, `topic ${prev.slug} moved Y when t9 grew`);
  }

  // Uneven set (Section 8): one topic of 1,000 notes + 20 topics of 10 notes do not overlap.
  const uneven = makeSyntheticGraph([
    { slug: "huge", name: "Huge Topic", count: 1000 },
    ...Array.from({ length: 20 }, (_, i) => ({
      slug: `small-${String(i).padStart(2, "0")}`,
      name: `Small ${i}`,
      count: 10,
    })),
  ]);
  const lUneven = computeMapLayout(uneven);
  for (let i = 0; i < lUneven.topics.length; i += 1) {
    for (let j = i + 1; j < lUneven.topics.length; j += 1) {
      const a = lUneven.topics[i];
      const b = lUneven.topics[j];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      assert.ok(d > a.radius + b.radius, `uneven topics ${a.slug} and ${b.slug} overlap`);
    }
  }
});

test("edge cases: empty, one note, zero links, identical-hash stress, and distant points never produce NaN or runaway grids", () => {
  // Empty
  const empty = computeMapLayout(makeSyntheticGraph([]));
  assert.equal(empty.nodes.length, 0);
  assert.ok(Number.isFinite(empty.bounds.minX) && Number.isFinite(empty.bounds.maxX));

  // Single note, zero links
  const single = computeMapLayout(makeSyntheticGraph([{ slug: "solo", name: "Solo", count: 1 }], 0));
  assert.equal(single.nodes.length, 1);
  assert.equal(single.nodes[0].x, 0);
  assert.equal(single.nodes[0].y, 0);

  // Zero links across 50 notes
  const noLinks = computeMapLayout(makeSyntheticGraph([{ slug: "iso", name: "Isolated", count: 50 }], 0));
  for (const node of noLinks.nodes) {
    assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y) && Number.isFinite(node.r));
  }

  // Pick index with a single very distant point does not blow up bucket count.
  const synthetic = computeMapLayout(makeSyntheticGraph([{ slug: "a", name: "A", count: 5 }], 0));
  synthetic.nodes[0].x = 1_000_000;
  synthetic.nodes[0].y = -1_000_000;
  const pickIndex = createPickIndex(synthetic);
  assert.ok(pickIndex.buckets.size <= 5);
  assert.ok(Number.isFinite(pickIndex.cellSize) && pickIndex.cellSize >= 1000);
});

test("camera zoomAtPoint keeps the world point under the pointer fixed and panByScreen translates cleanly", () => {
  const viewport = { width: 1200, height: 800 };
  const bounds = { minX: -500, minY: -400, maxX: 500, maxY: 400 };
  const limits = computeZoomLimits(bounds, viewport);
  const start = fitBounds(bounds, viewport, limits);

  const pointer = { x: 317, y: 241 };
  const worldBefore = screenToWorld(start, viewport, pointer.x, pointer.y);
  const zoomed = zoomAtPoint(start, viewport, pointer.x, pointer.y, 2.25, limits);
  const screenAfter = worldToScreen(zoomed, viewport, worldBefore.x, worldBefore.y);

  assert.ok(Math.abs(screenAfter.x - pointer.x) < 1e-6);
  assert.ok(Math.abs(screenAfter.y - pointer.y) < 1e-6);

  const panned = panByScreen(zoomed, 100, -50);
  const shifted = worldToScreen(panned, viewport, worldBefore.x, worldBefore.y);
  assert.ok(Math.abs(shifted.x - (pointer.x + 100)) < 1e-6);
  assert.ok(Math.abs(shifted.y - (pointer.y - 50)) < 1e-6);
});

test("label boxes never intersect each other or any visible dot at far, middle and close zoom", () => {
  const graph = makeSyntheticGraph(
    Array.from({ length: 10 }, (_, i) => ({
      slug: `topic-${i}`,
      name: `Topic ${i}`,
      count: 120,
    })),
    0.35,
  );
  const layout = computeMapLayout(graph);
  const viewport = { width: 1280, height: 760 };
  const limits = computeZoomLimits(layout.bounds, viewport);
  const fit = fitBounds(layout.bounds, viewport, limits);
  const visibility = computeVisibility(layout, {
    search: "",
    topicSlug: null,
    topicIsServerFiltered: false,
    kind: null,
    focus: null,
    selectedKey: null,
    hoveredKey: null,
  });
  const measure = (text: string) => text.length * 6.8;

  const cameras = [
    fit,
    { x: layout.topics[0].x, y: layout.topics[0].y, zoom: Math.min(limits.maxZoom, fit.zoom * 3.5) },
    { x: layout.nodes[0].x, y: layout.nodes[0].y, zoom: Math.min(limits.maxZoom, 2.0) },
  ];

  for (const cam of cameras) {
    const labels = placeLabels(layout, cam, viewport, visibility, measure);
    assert.ok(labels.length > 0, "at least some labels should be placed");
    // Pairwise label non-overlap
    for (let i = 0; i < labels.length; i += 1) {
      for (let j = i + 1; j < labels.length; j += 1) {
        assert.equal(
          boxesIntersect(labels[i].box, labels[j].box),
          false,
          `labels ${labels[i].text} and ${labels[j].text} overlap`,
        );
      }
      // Must not overlap ANY visible dot on screen.
      for (const node of layout.nodes) {
        const pt = worldToScreen(cam, viewport, node.x, node.y);
        const sr = Math.max(2.5, node.r * cam.zoom);
        const dotBox = { x1: pt.x - sr, y1: pt.y - sr, x2: pt.x + sr, y2: pt.y + sr };
        assert.equal(
          boxesIntersect(labels[i].box, dotBox),
          false,
          `label ${labels[i].text} covers dot ${node.key}`,
        );
      }
    }
  }
});

test("picking works at minimum and maximum zoom, ignores hidden nodes, and picks topic targets", () => {
  const graph = makeSyntheticGraph([
    { slug: "alpha", name: "Alpha", count: 20 },
    { slug: "beta", name: "Beta", count: 20 },
  ]);
  const layout = computeMapLayout(graph);
  const index = createPickIndex(layout);
  const viewport = { width: 1000, height: 700 };
  const limits = computeZoomLimits(layout.bounds, viewport);
  const target = layout.nodes[0];

  for (const zoom of [limits.minZoom, 1.0, limits.maxZoom]) {
    const cam = { x: target.x, y: target.y, zoom };
    const pt = worldToScreen(cam, viewport, target.x, target.y);
    const picked = pickNodeAtScreen(index, layout, cam, viewport, pt.x, pt.y);
    assert.equal(picked?.key, target.key, `failed to pick at zoom=${zoom}`);

    const hidden = new Uint8Array(layout.nodes.length);
    hidden[target.index] = 1;
    const pickedHidden = pickNodeAtScreen(index, layout, cam, viewport, pt.x, pt.y, hidden);
    assert.notEqual(pickedHidden?.key, target.key, "hidden node must not be picked");
  }

  assert.equal(
    pickTopicAtScreen([{ slug: "alpha", box: { x1: 10, y1: 10, x2: 120, y2: 34 } }], 50, 20),
    "alpha",
  );
  assert.equal(
    pickTopicAtScreen([{ slug: "alpha", box: { x1: 10, y1: 10, x2: 120, y2: 34 } }], 200, 20),
    null,
  );
});

test("visibility computes Focus depth 1 and 2, kind hiding, topic dimming and search matches", () => {
  const nodes: GraphNode[] = [
    { key: "t/decision/a", topic_slug: "t", topic_name: "Alpha", kind: "decision", title: "Root decision", summary: "", status: "active", degree: 1 },
    { key: "t/fact/b", topic_slug: "t", topic_name: "Alpha", kind: "fact", title: "Step one fact", summary: "", status: "active", degree: 2 },
    { key: "t/concept/c", topic_slug: "t", topic_name: "Alpha", kind: "concept", title: "Step two concept", summary: "", status: "active", degree: 2 },
    { key: "u/task/d", topic_slug: "u", topic_name: "Beta", kind: "task", title: "Step three task", summary: "", status: "active", degree: 1 },
  ];
  const edges: GraphEdge[] = [
    { from_key: "t/decision/a", rel: "supports", to_key: "t/fact/b" },
    { from_key: "t/fact/b", rel: "about", to_key: "t/concept/c" },
    { from_key: "t/concept/c", rel: "depends_on", to_key: "u/task/d" },
  ];
  const layout = computeMapLayout({
    topics: [
      { slug: "t", name: "Alpha", is_project: false, node_count: 3 },
      { slug: "u", name: "Beta", is_project: false, node_count: 1 },
    ],
    topics_truncated: false,
    topic_order: ["t", "u"],
    nodes,
    edges,
    nodes_truncated: false,
    edges_truncated: false,
    truncated: false,
    store_empty: false,
  });

  const idx = (key: string) => layout.nodeByKey.get(key)!.index;

  const depth1 = computeVisibility(layout, {
    search: "",
    topicSlug: null,
    topicIsServerFiltered: false,
    kind: null,
    focus: { key: "t/decision/a", depth: 1 },
    selectedKey: "t/decision/a",
    hoveredKey: null,
  });
  assert.equal(depth1.mapHidden[idx("t/decision/a")], 0);
  assert.equal(depth1.mapHidden[idx("t/fact/b")], 0);
  assert.equal(depth1.mapHidden[idx("t/concept/c")], 1);
  assert.equal(depth1.mapHidden[idx("u/task/d")], 1);

  const depth2 = computeVisibility(layout, {
    search: "",
    topicSlug: null,
    topicIsServerFiltered: false,
    kind: null,
    focus: { key: "t/decision/a", depth: 2 },
    selectedKey: "t/decision/a",
    hoveredKey: null,
  });
  assert.equal(depth2.mapHidden[idx("t/decision/a")], 0);
  assert.equal(depth2.mapHidden[idx("t/fact/b")], 0);
  assert.equal(depth2.mapHidden[idx("t/concept/c")], 0);
  assert.equal(depth2.mapHidden[idx("u/task/d")], 1);
  assert.equal(depth2.focusNeighbors.get(idx("t/fact/b"))?.depth, 1);
  assert.equal(depth2.focusNeighbors.get(idx("t/concept/c"))?.depth, 2);

  // Kind filter hides other kinds; search matches both titles and topic names.
  const searchAndKind = computeVisibility(layout, {
    search: "beta",
    topicSlug: null,
    topicIsServerFiltered: false,
    kind: "task",
    focus: null,
    selectedKey: null,
    hoveredKey: null,
  });
  assert.equal(searchAndKind.mapHidden[idx("u/task/d")], 0);
  assert.equal(searchAndKind.mapHidden[idx("t/decision/a")], 1);
  assert.deepEqual(searchAndKind.searchMatches, [idx("u/task/d")]);
  assert.equal(searchAndKind.matchedTopicSlugs.has("u"), true);
});

test("resumable layout slices on 1,200 notes stay well below the 50 ms main-thread block budget", () => {
  const graph = makeSyntheticGraph(
    Array.from({ length: 10 }, (_, i) => ({
      slug: `t-${i}`,
      name: `Topic ${i}`,
      count: 120,
    })),
    0.35,
  );
  const job = createLayoutJob(graph);
  let maxSliceMs = 0;
  let slices = 0;
  while (!job.done) {
    const start = performance.now();
    job.step(8);
    const dt = performance.now() - start;
    if (dt > maxSliceMs) maxSliceMs = dt;
    slices += 1;
  }
  assert.ok(slices >= 1);
  assert.ok(maxSliceMs < 50, `longest slice ${maxSliceMs.toFixed(2)} ms >= 50 ms`);
  assert.equal(job.result()?.nodes.length, 1200);
});
