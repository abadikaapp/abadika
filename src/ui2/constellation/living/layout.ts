/**
 * MP-WP43 and WP44: where every point is. Pure numbers: no DOM, no drawing.
 * Values are the ones of docs/ui/evidence/living-constellation (distances are
 * map units, one unit is one pixel at zoom 1).
 *
 * A node is `NODE_STRIDE` floats: distance R, angle A, turn speed W, and a
 * second circle of radius r, angle a, speed w around that place (zero for a
 * chat without a topic and for a topic's sun), then the point size and the
 * kind (what it is, plus 8 times its colour). The GPU and `nodePosition` read
 * the same numbers. Nodes are the chats, newest first, then one sun per topic.
 */
import { STATE_REPLACED, type LivingChats } from "./data.js";

export const NODE_STRIDE = 8;
/** Kinds below `NODE_SUN` are the chat states of `data.ts`. */
export const NODE_SUN = 4;
export const HUES = 8;
export const TILT = 0.74;
export const TOPIC_TURN = 0.012;
export const ZOOM_MIN = 0.03;
export const ZOOM_MAX = 12;
/** The least room between two topics. */
export const TOPIC_GAP = 24;
const TAU = Math.PI * 2;
const GOLDEN = 2.39996;
const SUN_SIZE = 6.4;
const DEAD_SIZE = 2.5;
const MAX_RINGS = 4;

export interface LivingTopicPlace {
  /** Index of the sun among the nodes. */
  readonly node: number;
  /** Chat nodes, newest first. */
  readonly members: readonly number[];
  /** How far the topic reaches from its sun. */
  readonly extent: number;
  readonly hue: number;
}

export interface LivingScene {
  /** All nodes: chats, then suns. */
  readonly count: number;
  readonly chats: number;
  readonly nodes: Float32Array;
  /** Distance of the oldest point; the fading uses it. */
  readonly rmax: number;
  /** Distance of the farthest thing; the fit uses it. */
  readonly reach: number;
  /** "Everything outside this ring is older than this year." */
  readonly rings: readonly { year: number; radius: number }[];
  readonly topics: readonly LivingTopicPlace[];
  /** Lines as node pairs, three numbers each: from, to, kind. */
  readonly links: Uint32Array;
  /** One per line: 1 when it was not there before the last change, so it fades in. */
  readonly fresh: Uint8Array;
}

/** Added to a node's kind number while a filter leaves it out: drawn faint. */
export const FILTERED_OUT = 64;

/** A stable number in [0, 1) from an id, so a place survives a restart. */
export function unitHash(id: string, salt: number): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < id.length; i += 1) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Distance of a chat when `newer` of `total` chats are newer than it. */
export function distanceFor(newer: number, total: number): number {
  return total > 0 ? 11.5 * Math.sqrt(total) * Math.pow(newer / total, 0.68) : 0;
}

/** How far a topic of `members` chats reaches from its sun. */
export function topicExtent(members: number): number {
  return 16 + 8.5 * Math.sqrt(members);
}

/**
 * Puts each sun at the distance of its newest chat, on an angle of its own.
 * Topics are placed oldest first, so a new topic moves no older one; when the
 * place is taken another angle and then a larger distance are tried until the
 * topic covers no other.
 */
function placeSuns(keys: readonly string[], extents: number[], wanted: number[]): [number, number][] {
  const placed: { x: number; y: number; extent: number }[] = [];
  return keys.map((key, t) => {
    const extent = extents[t]!;
    const base = unitHash(key, 5) * TAU;
    for (let q = 0; ; q += 1) {
      const radius = wanted[t]! * (1 + Math.floor(q / 12) * 0.05);
      const angle = base + q * GOLDEN;
      const x = radius * Math.cos(angle);
      const y = radius * Math.sin(angle);
      if (placed.every((o) => Math.hypot(x - o.x, y - o.y) >= o.extent + extent + TOPIC_GAP)) {
        placed.push({ x, y, extent });
        return [radius, angle % TAU];
      }
    }
  });
}

export function buildLivingScene(chats: LivingChats): LivingScene {
  const chatCount = chats.count;
  const topicCount = chats.topics.keys.length;
  const count = chatCount + topicCount;
  const nodes = new Float32Array(count * NODE_STRIDE);
  const rmax = chatCount ? distanceFor(chatCount - 1, chatCount) : 0;

  const members: number[][] = Array.from({ length: topicCount }, () => []);
  for (let i = 0; i < chatCount; i += 1) {
    const topic = chats.topic[i]!;
    if (topic >= 0) members[topic]!.push(i);
  }
  const extents = members.map((found) => topicExtent(found.length));
  const wanted = members.map((found, t) => Math.max(
    extents[t]! + 22,
    // A topic without a chat of its own waits at the edge.
    found.length ? distanceFor(found[0]!, chatCount) : rmax * 0.9,
  ));
  const suns = placeSuns(chats.topics.keys, extents, wanted);
  const hues = Array.from(chats.topics.order, (order) => order % HUES);

  const put = (node: number, values: readonly number[]) => nodes.set(values, node * NODE_STRIDE);
  for (let i = 0; i < chatCount; i += 1) {
    // A chat with a topic is placed with its sun, below.
    if (chats.topic[i]! >= 0) continue;
    const id = chats.ids[i]!;
    const size = 2.1 + unitHash(id, 2) * 1.1;
    const radius = distanceFor(i, chatCount);
    put(i, [radius, unitHash(id, 1) * TAU, TOPIC_TURN * (0.6 + 1.5 / (1 + radius / 160)), 0, 0, 0, size, chats.state[i]!]);
  }
  const topics = members.map((found, t): LivingTopicPlace => {
    const [R, A] = suns[t]!;
    const node = chatCount + t;
    put(node, [R, A, TOPIC_TURN, 0, 0, 0, SUN_SIZE, NODE_SUN + 8 * hues[t]!]);
    found.forEach((i, j) => {
      const id = chats.ids[i]!;
      const state = chats.state[i]!;
      const orbit = 15 + 8.5 * Math.sqrt(j) + 3 * unitHash(id, 3);
      const angle = j * GOLDEN + 0.4 * unitHash(id, 4);
      const size = state === STATE_REPLACED ? DEAD_SIZE : 3.1 + unitHash(id, 2) * 1.3;
      put(i, [R, A, TOPIC_TURN, orbit, angle % TAU, 0.5 / Math.sqrt(orbit), size, state + 8 * hues[t]!]);
    });
    return { node, members: found, extent: extents[t]!, hue: hues[t]! };
  });

  const links = new Uint32Array(chats.links.kind.length * 3);
  for (let k = 0; k < chats.links.kind.length; k += 1) {
    links.set([chats.links.from[k]!, chats.links.to[k]!, chats.links.kind[k]!], k * 3);
  }

  const rings: { year: number; radius: number }[] = [];
  if (chatCount > 1) {
    const newest = new Date(chats.dateMs[0]!).getUTCFullYear();
    const oldest = new Date(chats.dateMs[chatCount - 1]!).getUTCFullYear();
    for (let year = newest; year > oldest && rings.length < MAX_RINGS; year -= 1) {
      const start = Date.UTC(year, 0, 1);
      let low = 0;
      let high = chatCount;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (chats.dateMs[middle]! >= start) low = middle + 1;
        else high = middle;
      }
      const radius = distanceFor(low, chatCount);
      if (radius >= 30 && low < chatCount) rings.push({ year, radius });
    }
  }
  const reach = topics.reduce((far, topic, t) => Math.max(far, suns[t]![0] + topic.extent), rmax);
  return { count, chats: chatCount, nodes, rmax, reach, rings, topics, links, fresh: new Uint8Array(links.length / 3) };
}

/** Writes the place of node `i` at `phase` seconds of motion into `out`. */
export function nodePosition(scene: LivingScene, i: number, phase: number, out: [number, number]): [number, number] {
  const n = scene.nodes;
  const o = i * NODE_STRIDE;
  const angle = n[o + 1]! + n[o + 2]! * phase;
  const own = n[o + 4]! + n[o + 5]! * phase;
  out[0] = n[o]! * Math.cos(angle) + n[o + 3]! * Math.cos(own);
  out[1] = (n[o]! * Math.sin(angle) + n[o + 3]! * Math.sin(own)) * TILT;
  return out;
}

/** 1 in the middle, 0 at the oldest point. */
export function nearness(scene: LivingScene, i: number): number {
  return 1 - Math.min(1, Math.max(0, scene.nodes[i * NODE_STRIDE]! / Math.max(1, scene.rmax)));
}

/** Radius on screen of a chat without notes, in CSS pixels. The shader holds the same formula. */
export function screenRadius(size: number, zoom: number, near: number): number {
  return Math.min(3.2, Math.max(0.95, size * zoom)) * (0.75 + 0.5 * near);
}

/** Radius on screen of a curated chat or a sun. The shader holds the same formula. */
export function starRadius(size: number, zoom: number): number {
  return Math.max(1.5, size * zoom);
}
