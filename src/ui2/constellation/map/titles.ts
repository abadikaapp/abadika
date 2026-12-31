/**
 * The three title levels of the map (owner decision, 2026-12-31): the topic title in
 * the middle of its constellation, then one title per sub-topic, then note titles.
 * Pure: no DOM, no clock, same result for shuffled input.
 */
import type { MapLayout } from "./layout.js";

export interface SubTopic {
  topicSlug: string;
  /** Title of the most linked note of the group. */
  name: string;
  hubKey: string;
  members: number[];
  x: number;
  y: number;
  /** Distance from the centre to the farthest member, never below MIN_GROUP_RADIUS. */
  radius: number;
}

export interface TitleLevels {
  /** Per topic, in layout.topics order. */
  main: number[];
  /** Per sub-topic, in the given order. */
  sub: number[];
  /** Per node: how strongly its own title may show. */
  note: Float32Array;
}

export const SPLIT_GROUP_SIZE = 15;
const MIN_GROUP_SIZE = 3;
const HUB_MIN_LINKS = 4;
const MIN_GROUP_RADIUS = 44;

/** Screen sizes as a share of the shorter side of the map: [fade starts, fade ends]. */
const SPLIT_AT: readonly [number, number] = [0.33, 0.41];
const GROUP_CLOSE_AT: readonly [number, number] = [0.37, 0.48];
const TOPIC_CLOSE_AT: readonly [number, number] = [0.72, 0.92];
const PLAIN_NOTES_AT: readonly [number, number] = [0.34, 0.5];
/** Zoom relative to the whole map: there, even a huge topic keeps its main title. */
const LEAVING_WHOLE_MAP: readonly [number, number] = [1.05, 1.4];

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function smooth(value: number, [from, to]: readonly [number, number]): number {
  const t = Math.max(0, Math.min(1, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

/** Linked groups of at least three notes per topic; big groups are split around their hubs. */
export function findSubTopics(layout: MapLayout): SubTopic[] {
  const { nodes, edges } = layout;
  const adj: number[][] = Array.from({ length: nodes.length }, () => []);
  for (const edge of edges) {
    const a = edge.fromIndex;
    const b = edge.toIndex;
    if (a === b || nodes[a].topicSlug !== nodes[b].topicSlug) continue;
    if (!adj[a].includes(b)) adj[a].push(b);
    if (!adj[b].includes(a)) adj[b].push(a);
  }
  const byKey = (a: number, b: number): number => compareCodeUnits(nodes[a].key, nodes[b].key);
  for (const list of adj) list.sort(byKey);

  const rank = (members: number[]): number[] =>
    members.slice().sort((a, b) => adj[b].length - adj[a].length || byKey(a, b));

  const result: SubTopic[] = [];
  const add = (members: number[]): void => {
    if (members.length < MIN_GROUP_SIZE) return;
    const lead = members
      .slice()
      .sort((a, b) => nodes[b].degree - nodes[a].degree || byKey(a, b))[0];
    let x = 0;
    let y = 0;
    for (const m of members) {
      x += nodes[m].x;
      y += nodes[m].y;
    }
    x /= members.length;
    y /= members.length;
    let radius = MIN_GROUP_RADIUS;
    for (const m of members) radius = Math.max(radius, Math.hypot(nodes[m].x - x, nodes[m].y - y));
    result.push({
      topicSlug: nodes[lead].topicSlug,
      name: nodes[lead].title,
      hubKey: nodes[lead].key,
      members: members.slice().sort(byKey),
      x,
      y,
      radius,
    });
  };

  const seen = new Uint8Array(nodes.length);
  const starts = nodes.map((_, i) => i).sort(byKey);
  for (const start of starts) {
    if (seen[start] || adj[start].length === 0) continue;
    const component = [start];
    seen[start] = 1;
    for (let head = 0; head < component.length; head += 1) {
      for (const v of adj[component[head]]) {
        if (!seen[v]) {
          seen[v] = 1;
          component.push(v);
        }
      }
    }
    if (component.length < SPLIT_GROUP_SIZE) {
      add(component);
      continue;
    }

    const hubs: number[] = [];
    for (const m of rank(component)) {
      if (adj[m].length < HUB_MIN_LINKS) break;
      if (!hubs.some((h) => adj[h].includes(m))) hubs.push(m);
    }
    if (hubs.length < 2) {
      add(component);
      continue;
    }

    // Every note joins the nearest hub along the links; ties go to the bigger hub.
    const part = new Map<number, number>(hubs.map((h, i) => [h, i]));
    const queue = hubs.slice();
    for (let head = 0; head < queue.length; head += 1) {
      const u = queue[head];
      for (const v of adj[u]) {
        if (!part.has(v)) {
          part.set(v, part.get(u)!);
          queue.push(v);
        }
      }
    }
    const parts: number[][] = hubs.map(() => []);
    for (const m of queue) parts[part.get(m)!].push(m);
    // A part too small for a title of its own joins a neighbouring part.
    for (let i = parts.length - 1; i >= 0; i -= 1) {
      if (parts[i].length >= MIN_GROUP_SIZE) continue;
      let target = -1;
      for (const m of parts[i]) {
        for (const v of adj[m]) {
          const p = part.get(v)!;
          if (p !== i && (target < 0 || p < target)) target = p;
        }
      }
      if (target < 0) continue;
      for (const m of parts[i]) {
        part.set(m, target);
        parts[target].push(m);
      }
      parts[i] = [];
    }
    for (const members of parts) add(members);
  }

  result.sort((a, b) => b.members.length - a.members.length || compareCodeUnits(a.hubKey, b.hubKey));
  return result;
}

/**
 * How strongly each level shows at this zoom. It depends only on how large the topic
 * or group is on screen. For every group the three shares add up to one, so there is
 * never a moment without a title.
 */
export function titleLevels(
  layout: MapLayout,
  groups: readonly SubTopic[],
  zoom: number,
  viewport: { width: number; height: number },
  fitZoom = 0,
): TitleLevels {
  const away = fitZoom > 0 ? smooth(zoom / fitZoom, LEAVING_WHOLE_MAP) : 1;
  const ref = Math.max(1, Math.min(viewport.width, viewport.height));
  const topicSize = layout.topics.map((t) => (t.radius * zoom) / ref);
  const topicIndex = new Map(layout.topics.map((t, i) => [t.slug, i]));
  const grouped = new Set(groups.map((g) => g.topicSlug));
  const main = layout.topics.map((t, i) =>
    1 - away * smooth(topicSize[i], grouped.has(t.slug) ? SPLIT_AT : PLAIN_NOTES_AT),
  );
  const note = new Float32Array(layout.nodes.length);
  for (let i = 0; i < layout.nodes.length; i += 1) {
    const slug = layout.nodes[i].topicSlug;
    const size = topicSize[topicIndex.get(slug) ?? 0] ?? 0;
    // Loose notes and pairs get a title only when close.
    note[i] = away * smooth(size, grouped.has(slug) ? TOPIC_CLOSE_AT : PLAIN_NOTES_AT);
  }
  const sub = groups.map((group) => {
    const size = topicSize[topicIndex.get(group.topicSlug) ?? 0] ?? 0;
    const split = away * smooth(size, SPLIT_AT);
    const close = Math.max(
      smooth((group.radius * zoom) / ref, GROUP_CLOSE_AT),
      smooth(size, TOPIC_CLOSE_AT),
    );
    for (const m of group.members) note[m] = split * close;
    return split * (1 - close);
  });
  return { main, sub, note };
}

/** Zoom at which a group's notes show their titles (used when its title is clicked). */
export function zoomForGroup(group: SubTopic, viewport: { width: number; height: number }): number {
  return (Math.min(viewport.width, viewport.height) * (GROUP_CLOSE_AT[1] + 0.02)) / group.radius;
}

/**
 * At most `maxLines` lines no wider than `maxWidth`, broken at spaces. Text that does
 * not fit ends with an ellipsis after a whole word.
 */
export function wrapWords(
  text: string,
  measure: (value: string) => number,
  maxWidth: number,
  maxLines = 2,
): string[] {
  const words = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (let i = 0; i < words.length; i += 1) {
    const next = line ? `${line} ${words[i]}` : words[i];
    if (!line || measure(next) <= maxWidth) {
      line = next;
      continue;
    }
    if (lines.length === maxLines - 1) {
      while (measure(`${line}…`) > maxWidth && line.includes(" ")) {
        line = line.slice(0, line.lastIndexOf(" "));
      }
      lines.push(`${line}…`);
      return lines;
    }
    lines.push(line);
    line = words[i];
  }
  if (line) lines.push(line);
  return lines;
}
