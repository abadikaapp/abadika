import { findSubTopics, titleLevels, wrapWords } from "../src/ui2/constellation/map/titles.js";
import { computeFocusArrangement } from "../src/ui2/constellation/map/focus-layout.js";
import { planFocusTitles, planTitles, QUIET_DOT, quietDots, SUB_TITLE_GAP, type PlannedTitle } from "../src/ui2/constellation/map/title-plan.js";
import assert from "node:assert/strict";
import test from "node:test";
import type { ConstellationGraph, CuratedKind, GraphEdge, GraphNode } from "../src/ui2/constellation/types.js";
import {
  computeMapLayout,
  createLayoutJob,
  dotScreenRadius,
  topicStepRadius,
  type MapLayout,
} from "../src/ui2/constellation/map/layout.js";
import { buildRealisticConstellationFixture } from "./fixtures/constellation-realistic.js";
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

test("adding 1 and 10 notes inside a size step stays stable and preserves minimum spacing", () => {
  // Base 80 notes stays in the same size step through 90 notes.
  assert.equal(topicStepRadius(80), topicStepRadius(90));
  const full = buildRealisticConstellationFixture();
  const topicNodes = full.nodes.filter((n) => n.topic_slug === "sibambo");
  const sliceTopic = (count: number): ConstellationGraph => {
    const nodes = topicNodes.slice(0, count).map((n) => ({ ...n }));
    const keys = new Set(nodes.map((n) => n.key));
    const edges = full.edges.filter((e) => keys.has(e.from_key) && keys.has(e.to_key));
    const deg = new Map<string, number>();
    for (const e of edges) {
      deg.set(e.from_key, (deg.get(e.from_key) ?? 0) + 1);
      deg.set(e.to_key, (deg.get(e.to_key) ?? 0) + 1);
    }
    for (const n of nodes) n.degree = deg.get(n.key) ?? 0;
    return {
      topics: [{ slug: "sibambo", name: "Sibambo", is_project: true, node_count: nodes.length }],
      topics_truncated: false,
      topic_order: ["sibambo"],
      nodes,
      edges,
      nodes_truncated: false,
      edges_truncated: false,
      truncated: false,
      store_empty: false,
    };
  };

  assert.equal(topicStepRadius(150), topicStepRadius(160));
  const lBase = computeMapLayout(sliceTopic(150));
  const l1 = computeMapLayout(sliceTopic(151));
  const l10 = computeMapLayout(sliceTopic(160));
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

test("topic gravity packing never overlaps; new topics and same-step growth move no other topic (owner decision 2026-12-31)", () => {
  const ten = makeSyntheticGraph([
    { slug: "t0", name: "T0", count: 170 },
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

  // Outlines may follow each other's edge (not circles), but notes of two topics never mingle.
  for (const p of lTen.nodes) {
    for (const q of lTen.nodes) {
      if (p.topicSlug >= q.topicSlug) continue;
      const d = Math.hypot(p.x - q.x, p.y - q.y);
      assert.ok(d > 20, `${p.topicSlug} and ${q.topicSlug} mingle (${d.toFixed(1)})`);
    }
  }

  // Adding an 11th topic moves ZERO existing topics.
  const eleven = makeSyntheticGraph([
    { slug: "t0", name: "T0", count: 170 },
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

  // Growth inside a size step (t4: 80 -> 90, same stepRadius) moves ZERO topics (not even later ones).
  assert.equal(topicStepRadius(80), topicStepRadius(90));
  const sameStep = makeSyntheticGraph([
    { slug: "t0", name: "T0", count: 170 },
    { slug: "t1", name: "T1", count: 140 },
    { slug: "t2", name: "T2", count: 110 },
    { slug: "t3", name: "T3", count: 95 },
    { slug: "t4", name: "T4", count: 90 },
    { slug: "t5", name: "T5", count: 60 },
    { slug: "t6", name: "T6", count: 40 },
    { slug: "t7", name: "T7", count: 25 },
    { slug: "t8", name: "T8", count: 15 },
    { slug: "t9", name: "T9", count: 10 },
  ]);
  const lSameStep = computeMapLayout(sameStep);
  for (const prev of lTen.topics) {
    const next = lSameStep.topicBySlug.get(prev.slug)!;
    assert.equal(next.x, prev.x, `topic ${prev.slug} moved X during same-step growth`);
    assert.equal(next.y, prev.y, `topic ${prev.slug} moved Y during same-step growth`);
  }

  // Crossing a size step (t4: 80 -> 150) moves ZERO topics placed before t4 (t0..t3).
  const crossStep = makeSyntheticGraph([
    { slug: "t0", name: "T0", count: 170 },
    { slug: "t1", name: "T1", count: 140 },
    { slug: "t2", name: "T2", count: 110 },
    { slug: "t3", name: "T3", count: 95 },
    { slug: "t4", name: "T4", count: 150 },
    { slug: "t5", name: "T5", count: 60 },
    { slug: "t6", name: "T6", count: 40 },
    { slug: "t7", name: "T7", count: 25 },
    { slug: "t8", name: "T8", count: 15 },
    { slug: "t9", name: "T9", count: 10 },
  ]);
  const lCrossStep = computeMapLayout(crossStep);
  for (const slug of ["t0", "t1", "t2", "t3"]) {
    const prev = lTen.topicBySlug.get(slug)!;
    const next = lCrossStep.topicBySlug.get(slug)!;
    assert.equal(next.x, prev.x, `earlier topic ${slug} moved X when t4 crossed a step`);
    assert.equal(next.y, prev.y, `earlier topic ${slug} moved Y when t4 crossed a step`);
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
  for (const p of lUneven.nodes) {
    for (const q of lUneven.nodes) {
      if (p.topicSlug >= q.topicSlug) continue;
      assert.ok(Math.hypot(p.x - q.x, p.y - q.y) > 20, `uneven topics ${p.topicSlug} and ${q.topicSlug} mingle`);
    }
  }
});

test("realistic 1,200-note constellation hits every WP16 visual round 1 geometry target", () => {
  const graph = buildRealisticConstellationFixture();
  assert.equal(graph.nodes.length, 1200);
  assert.equal(graph.edges.length, 390);
  assert.equal(graph.topics.length, 10);
  const nodeByKey = new Map(graph.nodes.map((n) => [n.key, n]));
  for (const edge of graph.edges) {
    assert.equal(
      nodeByKey.get(edge.from_key)!.topic_slug,
      nodeByKey.get(edge.to_key)!.topic_slug,
      "realistic fixture must have zero cross-topic links",
    );
  }
  const unlinkedFrac = graph.nodes.filter((n) => n.degree === 0).length / graph.nodes.length;
  assert.ok(unlinkedFrac >= 0.55 && unlinkedFrac <= 0.65, `unlinked fraction ${unlinkedFrac} outside ~60%`);
  for (const n of graph.nodes) {
    assert.doesNotMatch(n.title, /#\d+$/, `title must not have #N suffix: ${n.title}`);
  }

  const layout = computeMapLayout(graph);

  // 1. Typical spacing & closest 5% spacing within each topic.
  const byTopic = new Map<string, typeof layout.nodes>();
  for (const node of layout.nodes) {
    let list = byTopic.get(node.topicSlug);
    if (!list) {
      list = [];
      byTopic.set(node.topicSlug, list);
    }
    list.push(node);
  }
  const nearestDists: number[] = [];
  for (const list of byTopic.values()) {
    for (let i = 0; i < list.length; i += 1) {
      let best = Number.POSITIVE_INFINITY;
      for (let j = 0; j < list.length; j += 1) {
        if (i === j) continue;
        const d = Math.hypot(list[i].x - list[j].x, list[i].y - list[j].y);
        if (d < best) best = d;
      }
      nearestDists.push(best);
    }
  }
  nearestDists.sort((a, b) => a - b);
  const typicalSpacing = percentile(nearestDists, 0.5);
  const p05Spacing = percentile(nearestDists, 0.05);
  assert.ok(
    p05Spacing / typicalSpacing >= 0.85,
    `closest 5% spacing / typical = ${(p05Spacing / typicalSpacing).toFixed(2)} < 0.85`,
  );

  // 2. Median and 95th percentile link length / typical spacing.
  const edgeLens = layout.edges
    .map((e) =>
      Math.hypot(
        layout.nodes[e.toIndex].x - layout.nodes[e.fromIndex].x,
        layout.nodes[e.toIndex].y - layout.nodes[e.fromIndex].y,
      ),
    )
    .sort((a, b) => a - b);
  const medLinkRatio = percentile(edgeLens, 0.5) / typicalSpacing;
  const p95LinkRatio = percentile(edgeLens, 0.95) / typicalSpacing;
  assert.ok(medLinkRatio <= 2.0, `median link / typical = ${medLinkRatio.toFixed(2)} > 2.0`);
  assert.ok(p95LinkRatio <= 3.2, `p95 link / typical = ${p95LinkRatio.toFixed(2)} > 3.2`);

  // 3. Edge crossings <= 200.
  const ccw = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) =>
    (cy - ay) * (bx - ax) > (by - ay) * (cx - ax);
  const segsCross = (
    ax: number, ay: number, bx: number, by: number,
    cx: number, cy: number, dx: number, dy: number,
  ) =>
    ccw(ax, ay, cx, cy, dx, dy) !== ccw(bx, by, cx, cy, dx, dy) &&
    ccw(ax, ay, bx, by, cx, cy) !== ccw(ax, ay, bx, by, dx, dy);
  let crossings = 0;
  for (let i = 0; i < layout.edges.length; i += 1) {
    const e1 = layout.edges[i];
    const a = layout.nodes[e1.fromIndex];
    const b = layout.nodes[e1.toIndex];
    for (let j = i + 1; j < layout.edges.length; j += 1) {
      const e2 = layout.edges[j];
      if (
        e1.fromIndex === e2.fromIndex ||
        e1.fromIndex === e2.toIndex ||
        e1.toIndex === e2.fromIndex ||
        e1.toIndex === e2.toIndex
      ) {
        continue;
      }
      const c = layout.nodes[e2.fromIndex];
      const d = layout.nodes[e2.toIndex];
      if (segsCross(a.x, a.y, b.x, b.y, c.x, c.y, d.x, d.y)) crossings += 1;
    }
  }
  assert.ok(crossings <= 200, `edge crossings ${crossings} > 200`);

  // 4. Median gap to nearest topic / topic radius <= 0.2 (using p98 distance from centroid).
  const topicStats = layout.topics.map((t) => {
    const list = byTopic.get(t.slug)!;
    const cx = list.reduce((s, n) => s + n.x, 0) / list.length;
    const cy = list.reduce((s, n) => s + n.y, 0) / list.length;
    const dists = list.map((n) => Math.hypot(n.x - cx, n.y - cy)).sort((a, b) => a - b);
    const r98 = percentile(dists, 0.98);
    return { cx, cy, r98 };
  });
  const gapRatios = topicStats
    .map((a, i) => {
      let minGap = Number.POSITIVE_INFINITY;
      for (let j = 0; j < topicStats.length; j += 1) {
        if (i === j) continue;
        const b = topicStats[j];
        const gap = Math.hypot(a.cx - b.cx, a.cy - b.cy) - a.r98 - b.r98;
        if (gap < minGap) minGap = gap;
      }
      return minGap / a.r98;
    })
    .sort((a, b) => a - b);
  const medGapRatio = percentile(gapRatios, 0.5);
  assert.ok(medGapRatio <= 0.2, `median gap / topic radius = ${medGapRatio.toFixed(2)} > 0.2`);

  // 5. Whole-map width / height between 1.4 and 1.8.
  const xs = layout.nodes.map((n) => n.x);
  const ys = layout.nodes.map((n) => n.y);
  const aspect = (Math.max(...xs) - Math.min(...xs)) / (Math.max(...ys) - Math.min(...ys));
  assert.ok(aspect >= 1.4 && aspect <= 1.8, `map width/height ${aspect.toFixed(2)} outside 1.4..1.8`);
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
        const sr = dotScreenRadius(node.r, cam.zoom);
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

test("hovered or selected note always shows its full wrapped title even in a dense cluster of faded dots, and far view hides ambient labels", () => {
  const graph = buildRealisticConstellationFixture();
  const layout = computeMapLayout(graph);
  const viewport = { width: 1180, height: 680 };
  const limits = computeZoomLimits(layout.bounds, viewport);
  const fit = fitBounds(layout.bounds, viewport, limits);
  const measure = (text: string) => text.length * 7.2;

  // 1. Far view with no hover/selection shows ZERO ambient note titles.
  const idleVis = computeVisibility(layout, {
    search: "",
    topicSlug: null,
    topicIsServerFiltered: false,
    kind: null,
    focus: null,
    selectedKey: null,
    hoveredKey: null,
  });
  const farLabels = placeLabels(layout, fit, viewport, idleVis, measure, { noteAlpha: new Float32Array(layout.nodes.length) });
  assert.equal(farLabels.length, 0, "no ambient note titles on far view");

  // 2. Hovering a dense hub in Sibambo ALWAYS displays its full title (wrapped to <= 2 lines)
  //    even at far zoom surrounded by hundreds of faded dots.
  const hub = layout.nodes
    .filter((n) => n.topicSlug === "sibambo")
    .sort((a, b) => b.degree - a.degree)[0]!;
  const hoverVis = computeVisibility(layout, {
    search: "",
    topicSlug: null,
    topicIsServerFiltered: false,
    kind: null,
    focus: null,
    selectedKey: null,
    hoveredKey: hub.key,
  });
  const hoverLabels = placeLabels(layout, fit, viewport, hoverVis, measure, { noteAlpha: new Float32Array(layout.nodes.length) });
  const primary = hoverLabels.find((l) => l.nodeIndex === hub.index);
  assert.ok(primary, "hovered dense hub must ALWAYS show its title");
  assert.equal(primary.text, hub.title, "hovered note must show its FULL untruncated title");
  assert.ok(primary.lines.length >= 1 && primary.lines.length <= 2);

  // 3. Also test hovering an unlinked note tucked inside a dense cluster of faded dots.
  const denseLoose = layout.nodes.find((n) => n.topicSlug === "sibambo" && n.degree === 0)!;
  const looseVis = computeVisibility(layout, {
    search: "",
    topicSlug: null,
    topicIsServerFiltered: false,
    kind: null,
    focus: null,
    selectedKey: null,
    hoveredKey: denseLoose.key,
  });
  const looseLabels = placeLabels(layout, fit, viewport, looseVis, measure, { noteAlpha: new Float32Array(layout.nodes.length) });
  const loosePrimary = looseLabels.find((l) => l.nodeIndex === denseLoose.index);
  assert.ok(loosePrimary, "hovered loose note in dense cluster must ALWAYS show its title");
  assert.equal(loosePrimary.text, denseLoose.title);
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

test("the three title levels follow the size on screen and never leave a topic without a title", () => {
  const layout = computeMapLayout(buildRealisticConstellationFixture());
  const groups = findSubTopics(layout);
  const viewport = { width: 1160, height: 685 };
  const topic = layout.topics.findIndex((t) => t.slug === "sibambo");
  const own = groups.map((g, i) => ({ g, i })).filter(({ g }) => g.topicSlug === "sibambo");
  assert.ok(own.length >= 2, "the big topic breaks into sub-topics");
  assert.ok(groups.every((g) => g.members.length >= 3), "pairs and loose notes get no title");

  const at = (screenRadius: number) =>
    titleLevels(layout, groups, screenRadius / layout.topics[topic].radius, viewport);
  const far = at(90);
  assert.equal(far.main[topic], 1);
  assert.ok(own.every(({ i }) => far.sub[i] === 0));
  const middle = at(300);
  assert.equal(middle.main[topic], 0);
  assert.ok(own.every(({ i }) => middle.sub[i] === 1 && middle.travel[i] === 0));
  const close = at(900);
  assert.ok(own.every(({ i }) => close.travel[i] === 1));
  assert.ok(own.every(({ g }) => g.members.some((m) => close.note[m] === 1)));

  for (let r = 40; r <= 900; r += 5) {
    const levels = at(r);
    for (const { i } of own) {
      assert.ok(Math.max(levels.main[topic], levels.sub[i]) >= 0.2, `radius ${r}`);
      assert.ok(levels.main[topic] < 0.25 || levels.sub[i] < 0.5, `both loud at radius ${r}`);
    }
    layout.topics.forEach((t, ti) => {
      if (groups.some((g) => g.topicSlug === t.slug)) return;
      const node = layout.nodes.findIndex((n) => n.topicSlug === t.slug);
      assert.ok(Math.max(levels.main[ti], levels.note[node]) >= 0.2, `plain topic at radius ${r}`);
    });
  }
});

test("zooming from far to close never prints two titles on each other or names a note twice", () => {
  const layout = computeMapLayout(buildRealisticConstellationFixture());
  const groups = findSubTopics(layout);
  const viewport = { width: 1160, height: 685 };
  const visibility = computeVisibility(layout, {
    search: "",
    topicSlug: null,
    topicIsServerFiltered: false,
    kind: null,
    focus: null,
    selectedKey: null,
    hoveredKey: null,
  });
  const fit = fitBounds(layout.bounds, viewport, computeZoomLimits(layout.bounds, viewport));
  for (const slug of ["sibambo", "kesehatan"]) {
    const topic = layout.topicBySlug.get(slug)!;
    const steps = Array.from({ length: 48 }, (_, i) => fit.zoom * Math.pow(1.07, i));
    for (const zoom of [...steps, ...steps.slice().reverse()]) {
      const t = Math.min(1, (zoom / fit.zoom - 1) / 0.6);
      const camera = { x: fit.x + (topic.x - fit.x) * t, y: fit.y + (topic.y - fit.y) * t, zoom };
      const titles = planTitles({
        layout,
        groups,
        camera,
        viewport,
        visibility,
        fitZoom: fit.zoom,
        measure: (text, size) => text.length * size * 0.55,
        countLabel: (count) => `${count} notes`,
      });
      assert.ok(titles.length > 0, `${slug} has a title at zoom ${zoom.toFixed(2)}`);
      const named = titles.filter((title) => title.nodeIndex >= 0).map((title) => title.nodeIndex);
      assert.equal(new Set(named).size, named.length, `${slug}: a note is named twice at ${zoom.toFixed(2)}`);
      for (let i = 0; i < titles.length; i += 1) {
        for (let j = i + 1; j < titles.length; j += 1) {
          assert.equal(
            boxesIntersect(titles[i].box, titles[j].box),
            false,
            `${slug} zoom ${zoom.toFixed(2)}: ${titles[i].lines[0]} / ${titles[j].lines[0]}`,
          );
        }
      }
    }
  }
});

test("a topic breaks into at most seven sub-topics, with clear space between their titles", () => {
  const layout = computeMapLayout(buildRealisticConstellationFixture());
  const groups = findSubTopics(layout);
  for (const topic of layout.topics) {
    assert.ok(groups.filter((g) => g.topicSlug === topic.slug).length <= 7, topic.slug);
  }
  const viewport = { width: 1160, height: 685 };
  const topic = layout.topicBySlug.get("sibambo")!;
  const titles = planTitles({
    layout,
    groups,
    camera: { x: topic.x, y: topic.y, zoom: (0.43 * 685) / topic.radius },
    viewport,
    visibility: computeVisibility(layout, {
      search: "",
      topicSlug: "sibambo",
      topicIsServerFiltered: false,
      kind: null,
      focus: null,
      selectedKey: null,
      hoveredKey: null,
    }),
    measure: (text, size) => text.length * size * 0.55,
    countLabel: (count) => `${count} notes`,
  });
  const subs = titles.filter((title) => title.kind === "group");
  assert.ok(subs.length >= 2 && subs.length <= 7, `${subs.length} sub-topic titles`);
  assert.ok(titles.filter((title) => title.kind === "topic").every((title) => title.id !== "sibambo"));
  for (const sub of subs) {
    for (const other of subs) {
      if (sub === other) continue;
      const apart = Math.max(
        other.box.x1 - sub.box.x2,
        sub.box.x1 - other.box.x2,
        other.box.y1 - sub.box.y2,
        sub.box.y1 - other.box.y2,
      );
      assert.ok(apart >= SUB_TITLE_GAP - 1, `${sub.lines[0]} is ${apart.toFixed(1)}px from ${other.lines[0]}`);
    }
  }
});

test("sub-topic groups are the same for shuffled input, and titles break at spaces", () => {
  const graph = buildRealisticConstellationFixture();
  const shuffled = {
    ...graph,
    nodes: graph.nodes.slice().reverse(),
    edges: graph.edges.slice().reverse(),
  };
  const describe = (input: typeof graph) => {
    const layout = computeMapLayout(input);
    return findSubTopics(layout).map((g) => [g.name, g.members.map((m) => layout.nodes[m].key)]);
  };
  assert.deepEqual(describe(shuffled), describe(graph));

  const measure = (text: string) => text.length * 10;
  assert.deepEqual(wrapWords("satu dua tiga empat lima enam tujuh", measure, 100), ["satu dua", "tiga…"]);
  assert.deepEqual(wrapWords("satu dua", measure, 100), ["satu dua"]);
});

test("Focus keeps the focused note in place, fans second steps beside their parent and names outward", () => {
  const layout = computeMapLayout(buildRealisticConstellationFixture());
  const hub = layout.nodes.slice().sort((a, b) => b.degree - a.degree)[0];
  const visibility = computeVisibility(layout, {
    search: "",
    topicSlug: null,
    topicIsServerFiltered: false,
    kind: null,
    focus: { key: hub.key, depth: 2 },
    selectedKey: hub.key,
    hoveredKey: null,
  });
  const viewport = { width: 1160, height: 685 };
  const focus = computeFocusArrangement(layout, visibility, viewport)!;
  assert.equal(focus.positions.get(hub.index)?.x, hub.x);
  for (const pos of focus.positions.values()) {
    if (pos.depth !== 2) continue;
    const parent = focus.positions.get(pos.parent)!;
    const side = Math.sign(parent.x - hub.x);
    assert.ok((pos.x - parent.x) * side > 0, "second step lies outward of its parent");
    assert.ok(Math.abs(pos.y - parent.y) < 90, "and stays beside it");
  }

  const shown = {
    ...layout,
    nodes: layout.nodes.map((node, i) => ({ ...node, ...(focus.positions.get(i) ?? {}) })),
  };
  const camera = fitBounds(focus.bounds, viewport, computeZoomLimits(layout.bounds, viewport));
  const titles = planFocusTitles({
    layout: shown,
    camera,
    viewport,
    visibility,
    measure: (text, size) => text.length * size * 0.55,
    dotRadius: (r) => dotScreenRadius(r, camera.zoom),
  });
  assert.ok(titles.length > 1);
  const centre = worldToScreen(camera, viewport, hub.x, hub.y).x;
  for (const title of titles) {
    if (title.nodeIndex === hub.index) continue;
    assert.equal(visibility.focusNeighbors.get(title.nodeIndex)?.depth, 1, "only the first ring is named");
    const dot = worldToScreen(camera, viewport, shown.nodes[title.nodeIndex].x, 0).x;
    assert.ok(dot >= centre ? title.box.x1 >= dot : title.box.x2 <= dot, "title is on the outer side");
  }
});

test("topics nestle: their discs fill at least 55% of the map's box", () => {
  const layout = computeMapLayout(buildRealisticConstellationFixture());
  const { minX, minY, maxX, maxY } = layout.bounds;
  const discs = layout.topics.reduce((sum, t) => sum + Math.PI * t.radius ** 2, 0);
  const cover = discs / ((maxX - minX) * (maxY - minY));
  assert.ok(cover >= 0.55, `cover ${cover.toFixed(2)}`);
});

test("a dot that a sub-topic title touches is faded as a whole", () => {
  const title = {
    kind: "group",
    lines: ["abcdefghij"],
    size: 16,
    weight: 600,
    x: 100,
    y: 50,
    lineHeight: 20,
    align: "center",
    alpha: 1,
  } as PlannedTitle;
  const measure = (text: string) => text.length * 10;
  const quiet = quietDots([title], measure);
  assert.equal(quiet(100, 50, 6), QUIET_DOT, "behind the letters");
  assert.equal(quiet(100, 64, 6), QUIET_DOT, "sticking out below the letters");
  assert.equal(quiet(100, 90, 6), 1, "clear of the letters");
  assert.equal(quietDots([{ ...title, kind: "note" }], measure)(100, 50, 6), 1);
});
