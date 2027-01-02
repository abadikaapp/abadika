/**
 * MP-WP44: what both ways of drawing need to know about a line: which ends it
 * joins and when it may show. Pure numbers.
 */
import { FILTERED_OUT, NODE_STRIDE, type LivingScene } from "./layout.js";

/** On screen, a line shorter than this is not drawn; it is full from the second value. */
export const LINE_FROM_PX = 22;
export const LINE_FULL_PX = 75;
/** A topic's own lines appear while its radius on screen grows through these. */
export const INNER_FROM_PX = 55;
export const INNER_FULL_PX = 100;
export const FRESH_LINE = 8;
/** A line bows by this share of its length. */
export const LINE_BOW = 0.13;

/** The topic a node belongs to, or -1. */
function topicOfNodes(scene: LivingScene): Int32Array {
  const topic = new Int32Array(scene.count).fill(-1);
  scene.topics.forEach((place, t) => {
    topic[place.node] = t;
    for (const member of place.members) topic[member] = t;
  });
  return topic;
}

/**
 * Four numbers per line: from, to, kind (plus `FRESH_LINE` while it fades in),
 * and the reach of the topic both ends are in (-1 for a line between topics,
 * which shows from far away).
 */
export function lineInstances(scene: LivingScene): Float32Array {
  const topic = topicOfNodes(scene);
  const count = scene.links.length / 3;
  const out = new Float32Array(count * 4);
  for (let k = 0; k < count; k += 1) {
    const from = scene.links[k * 3]!;
    const to = scene.links[k * 3 + 1]!;
    const inside = topic[from]! >= 0 && topic[from] === topic[to];
    // A line to something filtered out never shows.
    const left = scene.nodes[from * NODE_STRIDE + 7]! >= FILTERED_OUT || scene.nodes[to * NODE_STRIDE + 7]! >= FILTERED_OUT;
    const inner = left ? 0 : inside ? scene.topics[topic[from]!]!.extent : -1;
    out.set([from, to, scene.links[k * 3 + 2]! + (scene.fresh[k] ? FRESH_LINE : 0), inner], k * 4);
  }
  return out;
}

export function smooth(value: number, from: number, to: number): number {
  const t = Math.max(0, Math.min(1, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

/** How strongly a line shows: its length on screen, and for a topic's own lines the zoom. */
export function lineShow(lengthPx: number, inner: number, zoom: number): number {
  const long = smooth(lengthPx, LINE_FROM_PX, LINE_FULL_PX);
  return inner < 0 ? long : long * smooth(inner * zoom, INNER_FROM_PX, INNER_FULL_PX);
}
