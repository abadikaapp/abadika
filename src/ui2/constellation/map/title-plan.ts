/**
 * Every title on the map for one camera, placed together so that no two visible
 * titles overlap, whatever their level. Pure: no DOM, no clock, no memory of the
 * previous frame.
 */
import { worldToScreen, type CameraState, type Viewport } from "./camera.js";
import { boxesIntersect, placeLabels, type PlacedLabel, type ScreenBox } from "./label-placement.js";
import type { MapLayout } from "./layout.js";
import { titleLevels, wrapWords, type SubTopic } from "./titles.js";
import type { VisibilityState } from "./visibility.js";

export type Measure = (text: string, size: number, weight: number) => number;

export interface PlannedTitle {
  kind: "topic" | "group" | "note";
  /** Topic slug, lead note key or note key. */
  id: string;
  /** -1 for a topic. */
  nodeIndex: number;
  lines: string[];
  count: string;
  size: number;
  weight: number;
  /** Anchor matching `align`; middle of the first line. */
  x: number;
  y: number;
  lineHeight: number;
  align: "center" | "left" | "right";
  box: ScreenBox;
  alpha: number;
  /** 0 = hovered or selected, 1 = highlighted, 2 = the rest. */
  priority: number;
  /** Needs a solid backing to stay readable. */
  backed: boolean;
}

export interface TitlePlanInput {
  layout: MapLayout;
  groups: readonly SubTopic[];
  camera: CameraState;
  viewport: Viewport;
  visibility: VisibilityState;
  fitZoom?: number;
  measure: Measure;
  countLabel(count: number): string;
  reservedBoxes?: readonly ScreenBox[];
  maxNotes?: number;
}

/** Clear space around a sub-topic title standing over its area. */
export const SUB_TITLE_GAP = 24;
const SUB_WIDTH = 190;
const NOTE_WIDTH = 150;

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

function grow(box: ScreenBox, by: number): ScreenBox {
  return { x1: box.x1 - by, y1: box.y1 - by, x2: box.x2 + by, y2: box.y2 + by };
}

export function noteTitle(label: PlacedLabel, key: string): PlannedTitle {
  return {
    kind: "note",
    id: key,
    nodeIndex: label.nodeIndex,
    lines: label.lines,
    count: "",
    size: 13,
    weight: label.priority === 0 ? 600 : 500,
    x: label.x,
    y: label.y,
    lineHeight: label.lineHeight,
    align: label.align,
    box: label.box,
    alpha: label.alpha,
    priority: label.priority,
    backed: label.priority === 0 && label.forced,
  };
}

export function planTitles(input: TitlePlanInput): PlannedTitle[] {
  const { layout, groups, camera, viewport, visibility: vis, measure } = input;
  const levels = titleLevels(layout, groups, camera.zoom, viewport, input.fitZoom ?? 0);
  const vw = viewport.width;
  const vh = viewport.height;
  const controls = input.reservedBoxes ?? [];
  const out: PlannedTitle[] = [];
  const taken: ScreenBox[] = [];
  const noteMeasure = (text: string): number => measure(text, 13, 500);
  const inside = (b: ScreenBox): boolean => b.x1 >= 0 && b.x2 <= vw && b.y1 >= 0 && b.y2 <= vh;
  const free = (b: ScreenBox, gap: number): boolean => {
    const wide = grow(b, gap);
    return !taken.some((other) => boxesIntersect(wide, other));
  };

  // 1. The note being looked at and search matches come first.
  const wanted = new Set<number>();
  for (let i = 0; i < layout.nodes.length; i += 1) {
    if (vis.mapHidden[i]) continue;
    if (i === vis.activeEdgeNodeIndex || vis.mapHighlighted[i]) wanted.add(i);
  }
  if (wanted.size > 0) {
    for (const label of placeLabels(layout, camera, viewport, vis, noteMeasure, {
      candidatesOnly: wanted,
      reservedBoxes: controls,
      maxLabels: input.maxNotes,
    })) {
      out.push(noteTitle(label, layout.nodes[label.nodeIndex].key));
      taken.push(label.box);
    }
  }
  taken.push(...controls);

  const shownTopic = new Map<string, boolean>();
  for (let n = 0; n < layout.nodes.length; n += 1) {
    if (vis.mapHidden[n]) continue;
    const slug = layout.nodes[n].topicSlug;
    shownTopic.set(slug, (shownTopic.get(slug) ?? false) || !vis.mapDimmed[n]);
  }
  const searching = vis.searchMatches.length > 0;
  const stepBack = searching ? 0.22 : vis.activeEdgeNodeIndex >= 0 ? 0.4 : 1;
  const chosenTopic = !searching && [...shownTopic.values()].some((strong) => !strong);

  // 2. Topic titles.
  layout.topics.forEach((topic, i) => {
    const strong = shownTopic.get(topic.slug);
    if (strong === undefined) return;
    const matched = vis.matchedTopicSlugs.has(topic.slug);
    // A topic that was not chosen keeps only its quiet main title, and only whole.
    const neighbour = chosenTopic && !strong;
    const alpha = neighbour ? 0.22 : levels.main[i] * (matched ? 1 : strong ? stepBack : 0.22);
    if (alpha <= 0.06) return;
    const c = worldToScreen(camera, viewport, topic.x, topic.y);
    if (c.x < -40 || c.x > vw + 40 || c.y < -20 || c.y > vh + 20) return;
    const full = vw < 500 ? 14 : 20;
    const room = Math.max(110, topic.radius * camera.zoom * 1.7);
    const count = input.countLabel(topic.activeCount);
    // Where room is short, a topic title gets smaller and loses its count.
    const attempts: Array<[number, boolean]> = [[full, true], [Math.min(16, full), true], [13, false]];
    for (const [start, withCount] of attempts) {
      let size = start;
      const wide = withCount ? room : Math.max(room, 160);
      let lines = wrapWords(topic.name, (t) => measure(t, size, 600), wide);
      if (lines.some((line) => measure(line, size, 600) > wide * 1.15)) {
        size -= 3;
        lines = wrapWords(topic.name, (t) => measure(t, size, 600), wide * 1.15);
      }
      const lineHeight = size + 4;
      let width = Math.max(...lines.map((line) => measure(line, size, 600)));
      if (withCount) width = Math.max(width, measure(count, 12, 400));
      const height = lines.length * lineHeight + (withCount ? 16 : 0);
      let box: ScreenBox | null = null;
      for (const [fx, fy] of [[0, 0], [0, -0.6], [0, 0.6], [0, -1.1], [0, 1.1], [-0.5, 0], [0.5, 0], [-0.5, -1], [0.5, 1]]) {
        const half = width / 2 + 4;
        const x = neighbour ? c.x + fx * width : Math.max(half, Math.min(vw - half, c.x + fx * width));
        const y = c.y + fy * height;
        const candidate = { x1: x - half, y1: y - height / 2 - 2, x2: x + half, y2: y + height / 2 + 2 };
        if (neighbour && !inside(candidate)) continue;
        if (!free(candidate, 0)) continue;
        box = candidate;
        break;
      }
      if (!box) continue;
      taken.push(box);
      out.push({
        kind: "topic",
        id: topic.slug,
        nodeIndex: -1,
        lines,
        count: withCount ? count : "",
        size,
        weight: 600,
        x: (box.x1 + box.x2) / 2,
        y: box.y1 + 2 + lineHeight / 2,
        lineHeight,
        align: "center",
        box,
        alpha,
        priority: matched ? 1 : 2,
        backed: false,
      });
      break;
    }
  });

  // 3. Sub-topic titles. Zooming in, each one travels to its lead note and becomes its title.
  const moving: Array<{ group: SubTopic; index: number; node: number }> = [];
  groups.forEach((group, index) => {
    if (levels.sub[index] <= 0.04) return;
    const node = layout.nodeByKey.get(group.hubKey);
    if (!node || vis.mapHidden[node.index] || wanted.has(node.index)) return;
    if (group.members.every((m) => vis.mapHidden[m] || vis.mapDimmed[m])) return;
    moving.push({ group, index, node: node.index });
  });
  // Where each travelling title will end up: the place its note title would take.
  const arriving = new Set(moving.filter((m) => levels.travel[m.index] > 0).map((m) => m.node));
  const slots = new Map<number, PlacedLabel>();
  if (arriving.size > 0) {
    for (const label of placeLabels(layout, camera, viewport, vis, noteMeasure, {
      candidatesOnly: arriving,
      noteAlpha: new Float32Array(layout.nodes.length).fill(1),
      reservedBoxes: controls,
      // A hub ringed by its own notes still needs a place for its title.
      force: true,
    })) {
      slots.set(label.nodeIndex, label);
    }
  }
  for (const { group, index, node } of moving) {
    const t = levels.travel[index];
    const slot = slots.get(node);
    const alpha = levels.sub[index] * stepBack * lerp(1, 0.92, t);
    if (alpha <= 0.04) continue;
    const size = Math.round(lerp(16, 13, t) * 2) / 2;
    const weight = t < 0.5 ? 600 : 500;
    let lines = wrapWords(group.name, (text) => measure(text, size, weight), lerp(SUB_WIDTH, NOTE_WIDTH, t));
    if (slot && t > 0.92) lines = slot.lines;
    const lineHeight = size + 3;
    const width = Math.max(...lines.map((line) => measure(line, size, weight)));
    const height = lines.length * lineHeight;
    const home = worldToScreen(camera, viewport, group.x, group.y);
    const note = layout.nodes[node];
    const dot = worldToScreen(camera, viewport, note.x, note.y);
    const end = slot
      ? { x: (slot.box.x1 + slot.box.x2) / 2, y: (slot.box.y1 + slot.box.y2) / 2 }
      : { x: dot.x, y: dot.y + 14 + height / 2 };
    const gap = lerp(SUB_TITLE_GAP, 1, Math.min(1, t * 2));
    const offsets =
      t > 0.92 ? [[0, 0]] : [[0, 0], [0, -1.4], [0, 1.4], [-0.6, 0], [0.6, 0], [0, -2.6], [0, 2.6]];
    for (const [fx, fy] of offsets) {
      const x = lerp(home.x + fx * width, end.x, t);
      const y = lerp(home.y + fy * height, end.y, t);
      const box = { x1: x - width / 2 - 2, y1: y - height / 2 - 1, x2: x + width / 2 + 2, y2: y + height / 2 + 1 };
      if (!inside(box) || !free(box, gap)) continue;
      taken.push(box);
      out.push({
        kind: "group",
        id: group.hubKey,
        nodeIndex: node,
        lines,
        count: "",
        size,
        weight,
        x,
        y: y - height / 2 + lineHeight / 2,
        lineHeight,
        align: "center",
        box,
        alpha,
        priority: 2,
        backed: false,
      });
      break;
    }
  }

  // 4. Note titles, only where no larger title is.
  const ambient = new Set<number>();
  for (let i = 0; i < layout.nodes.length; i += 1) {
    if (levels.note[i] > 0.02 && !wanted.has(i)) ambient.add(i);
  }
  if (ambient.size > 0) {
    for (const label of placeLabels(layout, camera, viewport, vis, noteMeasure, {
      candidatesOnly: ambient,
      noteAlpha: levels.note,
      reservedBoxes: taken,
      maxLabels: input.maxNotes,
    })) {
      if (label.priority < 2) continue;
      out.push(noteTitle(label, layout.nodes[label.nodeIndex].key));
    }
  }
  return out;
}

/** Widest line of a Focus title. */
export const FOCUS_TITLE_WIDTH = 170;

/**
 * Focus titles sit on the outer side of their dot, away from the focused note, so no
 * link from the centre runs through them. With two steps they sit just above the
 * line, and only the first ring is named.
 */
export function planFocusTitles(input: {
  layout: MapLayout;
  camera: CameraState;
  viewport: Viewport;
  visibility: VisibilityState;
  measure: Measure;
  dotRadius(worldR: number): number;
  only?: ReadonlySet<number>;
}): PlannedTitle[] {
  const { layout, camera, viewport, visibility: vis, measure } = input;
  const root = vis.focusRootIndex;
  if (root < 0) return [];
  const rootX = layout.nodes[root].x;
  let twoSteps = false;
  for (const info of vis.focusNeighbors.values()) if (info.depth === 2) twoSteps = true;
  const wanted =
    input.only ??
    new Set([root, ...[...vis.focusNeighbors].filter(([, info]) => info.depth === 1).map(([i]) => i)]);
  const order = [...wanted].sort(
    (a, b) =>
      (a === root ? 0 : 1) - (b === root ? 0 : 1) ||
      layout.nodes[b].degree - layout.nodes[a].degree ||
      (layout.nodes[a].key < layout.nodes[b].key ? -1 : 1),
  );
  const out: PlannedTitle[] = [];
  const lineHeight = 16;
  for (const i of order) {
    if (vis.mapHidden[i]) continue;
    const node = layout.nodes[i];
    const p = worldToScreen(camera, viewport, node.x, node.y);
    const reach = input.dotRadius(node.r) + 7;
    const isRoot = i === root;
    const depthTwo = vis.focusNeighbors.get(i)?.depth === 2;
    const text = (value: string): number => measure(value, 13, isRoot ? 600 : 500);
    for (const maxLines of isRoot || !twoSteps || depthTwo ? [2, 1] : [1]) {
      const lines = wrapWords(node.title, text, FOCUS_TITLE_WIDTH, maxLines);
      if (lines.length === 0) break;
      const width = Math.max(...lines.map(text));
      const height = lines.length * lineHeight;
      const right = node.x >= rootX;
      const align = isRoot ? "center" : right ? "left" : "right";
      const x = isRoot ? p.x : right ? p.x + reach : p.x - reach;
      const top = isRoot ? p.y + reach + 8 : twoSteps && !depthTwo ? p.y - height - 3 : p.y - height / 2;
      const x1 = align === "center" ? x - width / 2 : align === "left" ? x : x - width;
      const box = { x1: x1 - 2, y1: top - 1, x2: x1 + width + 2, y2: top + height + 1 };
      if (!isRoot && !input.only && out.some((other) => boxesIntersect(box, other.box))) continue;
      out.push({
        kind: "note",
        id: node.key,
        nodeIndex: i,
        lines,
        count: "",
        size: 13,
        weight: isRoot ? 600 : 500,
        x,
        y: top + lineHeight / 2,
        lineHeight,
        align,
        box,
        alpha: 1,
        priority: isRoot ? 0 : 1,
        backed: isRoot || Boolean(input.only),
      });
      break;
    }
  }
  return out;
}

/** How strongly a dot under a sub-topic title is still drawn. */
export const QUIET_DOT = 0.28;
/** Dots this close to the letters already start to fade, so that it never jumps. */
const QUIET_REACH = 4;

/**
 * Sub-topic titles clear only the lines behind their letters. A dot they touch is
 * drawn whole, never cut, and quieter as a whole. Returns the strength for a dot.
 */
export function quietDots(titles: readonly PlannedTitle[], measure: Measure): (x: number, y: number, radius: number) => number {
  const lines: Array<ScreenBox & { alpha: number }> = [];
  for (const title of titles) {
    if (title.kind !== "group") continue;
    title.lines.forEach((line, i) => {
      const width = measure(line, title.size, title.weight);
      const x1 = title.align === "left" ? title.x : title.align === "right" ? title.x - width : title.x - width / 2;
      const y = title.y + title.lineHeight * i;
      lines.push({ x1, y1: y - title.size * 0.6, x2: x1 + width, y2: y + title.size * 0.6, alpha: title.alpha });
    });
  }
  return (x, y, radius) => {
    let strength = 1;
    for (const line of lines) {
      const gap = Math.hypot(Math.max(line.x1 - x, 0, x - line.x2), Math.max(line.y1 - y, 0, y - line.y2)) - radius;
      if (gap >= QUIET_REACH) continue;
      const touch = Math.min(1, 1 - gap / QUIET_REACH);
      strength = Math.min(strength, 1 - (1 - QUIET_DOT) * touch * Math.min(1, line.alpha));
    }
    return strength;
  };
}
