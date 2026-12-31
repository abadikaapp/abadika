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
  /** Per sub-topic, in the given order: how strongly its title shows. */
  sub: number[];
  /** Per sub-topic: 0 = over its area, 1 = it has become its lead note's own title. */
  travel: number[];
  /** Per node: how strongly its own title may show (lead notes use `sub`). */
  note: Float32Array;
}

export const SPLIT_GROUP_SIZE = 15;
const MIN_GROUP_SIZE = 3;
const HUB_MIN_LINKS = 4;
const MIN_GROUP_RADIUS = 44;
const MAX_SUB_TOPICS = 7;

/**
 * Topic radius on screen as a share of the shorter side of the map: [starts, ends].
 * The main title is nearly gone before the sub-topic titles are clearly readable.
 */
const MAIN_OUT: readonly [number, number] = [0.3, 0.37];
const SUB_IN: readonly [number, number] = [0.32, 0.4];
const TRAVEL_AT: readonly [number, number] = [0.56, 0.9];
const PLAIN_OUT: readonly [number, number] = [0.32, 0.42];
const PLAIN_IN: readonly [number, number] = [0.34, 0.42];
/** Other note titles come in only when the sub-topic title has mostly left. */
const NOTES_AFTER_TRAVEL: readonly [number, number] = [0.7, 1];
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
  const found = new Map<string, number[][]>();
  const add = (members: number[]): void => {
    if (members.length < MIN_GROUP_SIZE) return;
    const slug = nodes[members[0]].topicSlug;
    const list = found.get(slug);
    if (list) list.push(members);
    else found.set(slug, [members]);
  };
  const build = (members: number[]): void => {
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

  const middle = (members: number[]): [number, number] => {
    let x = 0;
    let y = 0;
    for (const m of members) {
      x += nodes[m].x;
      y += nodes[m].y;
    }
    return [x / members.length, y / members.length];
  };
  for (const topic of layout.topics) {
    const list = found.get(topic.slug);
    if (!list) continue;
    const limit = Math.max(2, Math.min(MAX_SUB_TOPICS, Math.round(Math.sqrt(topic.drawnCount) / 1.8)));
    const order = (a: number[], b: number[]): number => b.length - a.length || byKey(rank(a)[0], rank(b)[0]);
    list.sort(order);
    // The smallest group joins whichever group lies nearest on the map.
    while (list.length > limit) {
      const small = list.pop()!;
      const [sx, sy] = middle(small);
      let best = 0;
      let bestD = Number.POSITIVE_INFINITY;
      list.forEach((other, i) => {
        const [x, y] = middle(other);
        const d = Math.hypot(x - sx, y - sy);
        if (d < bestD) {
          best = i;
          bestD = d;
        }
      });
      list[best] = list[best].concat(small);
      list.sort(order);
    }
    for (const members of list) build(members);
  }

  result.sort((a, b) => b.members.length - a.members.length || compareCodeUnits(a.hubKey, b.hubKey));
  return result;
}

/**
 * How strongly each level shows at this zoom. It depends only on how large the topic
 * is on screen, so zooming out reverses zooming in exactly.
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
  const share = layout.topics.map((t) => (t.radius * zoom) / ref);
  const topicIndex = new Map(layout.topics.map((t, i) => [t.slug, i]));
  const grouped = new Set(groups.map((g) => g.topicSlug));
  const main = layout.topics.map(
    (t, i) => 1 - away * smooth(share[i], grouped.has(t.slug) ? MAIN_OUT : PLAIN_OUT),
  );
  const note = new Float32Array(layout.nodes.length);
  for (let i = 0; i < layout.nodes.length; i += 1) {
    const slug = layout.nodes[i].topicSlug;
    const size = share[topicIndex.get(slug) ?? 0] ?? 0;
    // Loose notes and pairs get a title only when close.
    note[i] =
      away * (grouped.has(slug) ? smooth(smooth(size, TRAVEL_AT), NOTES_AFTER_TRAVEL) : smooth(size, PLAIN_IN));
  }
  const sub: number[] = [];
  const travel: number[] = [];
  for (const group of groups) {
    const size = share[topicIndex.get(group.topicSlug) ?? 0] ?? 0;
    sub.push(away * smooth(size, SUB_IN));
    travel.push(away * smooth(size, TRAVEL_AT));
  }
  for (const group of groups) {
    const lead = layout.nodeByKey.get(group.hubKey);
    if (lead) note[lead.index] = 0;
  }
  return { main, sub, travel, note };
}

/** Zoom at which a topic's sub-topic titles have become note titles. */
export function zoomForNotes(topicRadius: number, viewport: { width: number; height: number }): number {
  return (Math.min(viewport.width, viewport.height) * (TRAVEL_AT[1] + 0.02)) / Math.max(1, topicRadius);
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
