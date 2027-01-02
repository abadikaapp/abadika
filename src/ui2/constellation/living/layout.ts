/**
 * MP-WP43: where every point is. Pure numbers: no DOM, no drawing. Values are
 * the ones of docs/ui/evidence/living-constellation (distances are map units,
 * one unit is one pixel at zoom 1).
 *
 * A node is `NODE_STRIDE` floats: distance R, angle A, turn speed W, and a
 * second circle of radius r, angle a, speed w around that place (zero for a
 * chat without a topic; WP44 uses it for members of a topic), then the point
 * size and the kind. The GPU and `nodePosition` read the same numbers.
 */
import type { LivingChats } from "./data.js";

export const NODE_STRIDE = 8;
export const NODE_CHAT = 0;
export const TILT = 0.74;
export const TOPIC_TURN = 0.012;
export const ZOOM_MIN = 0.03;
export const ZOOM_MAX = 12;
const TAU = Math.PI * 2;
const MAX_RINGS = 4;

export interface LivingScene {
  readonly count: number;
  readonly nodes: Float32Array;
  /** Distance of the oldest point; the fit and the fading use it. */
  readonly rmax: number;
  /** "Everything outside this ring is older than this year." */
  readonly rings: readonly { year: number; radius: number }[];
}

/** A stable number in [0, 1) from a chat id, so a place survives a restart. */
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

export function buildLivingScene(chats: LivingChats): LivingScene {
  const count = chats.count;
  const nodes = new Float32Array(count * NODE_STRIDE);
  for (let i = 0; i < count; i += 1) {
    const radius = distanceFor(i, count);
    const id = chats.ids[i]!;
    nodes[i * NODE_STRIDE] = radius;
    nodes[i * NODE_STRIDE + 1] = unitHash(id, 1) * TAU;
    nodes[i * NODE_STRIDE + 2] = TOPIC_TURN * (0.6 + 1.5 / (1 + radius / 160));
    nodes[i * NODE_STRIDE + 6] = 2.1 + unitHash(id, 2) * 1.1;
    nodes[i * NODE_STRIDE + 7] = NODE_CHAT;
  }
  const rings: { year: number; radius: number }[] = [];
  if (count > 1) {
    const newest = new Date(chats.dateMs[0]!).getUTCFullYear();
    const oldest = new Date(chats.dateMs[count - 1]!).getUTCFullYear();
    for (let year = newest; year > oldest && rings.length < MAX_RINGS; year -= 1) {
      const start = Date.UTC(year, 0, 1);
      let low = 0;
      let high = count;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (chats.dateMs[middle]! >= start) low = middle + 1;
        else high = middle;
      }
      const radius = distanceFor(low, count);
      if (radius >= 30 && low < count) rings.push({ year, radius });
    }
  }
  return { count, nodes, rmax: count ? distanceFor(count - 1, count) : 0, rings };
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

/** Radius on screen, in CSS pixels. The shader holds the same formula. */
export function screenRadius(size: number, zoom: number, near: number): number {
  return Math.min(3.2, Math.max(0.95, size * zoom)) * (0.75 + 0.5 * near);
}
