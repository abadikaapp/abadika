/**
 * MP-WP43 and WP44: what is drawn above the points, the same in both ways of
 * drawing: the warm middle, the year rings, "Newest chat", the topic titles and
 * the chosen point. A title is drawn whole, clear of the others, or not at all.
 */
import {
  TILT, nodePosition, type LivingScene, FILTERED_OUT, NODE_STRIDE,
} from "./layout.js";
import type { LivingColors, LivingFrame } from "./view.js";

const TAU = Math.PI * 2;

export interface OverlayText {
  newest: string;
  before(year: number): string;
  /** Name of topic `t`, and whether it sits under another topic (shown calmly). */
  topic(t: number): { name: string; sub: boolean };
}

/** The part of the map under the card, from the right or the bottom edge. */
export interface Cover {
  right: number;
  bottom: number;
}

export interface PlacedTitle {
  topic: number;
  /** Left, top, width, height in CSS pixels. */
  box: [number, number, number, number];
}

/** One title per this many square pixels: far away only the largest topics are named. */
const AREA_PER_TITLE = 26_000;
const MIN_TITLES = 6;

interface TitleInput {
  scene: LivingScene;
  /** Sun places on screen, per topic. */
  suns: readonly (readonly [number, number])[];
  zoom: number;
  width: number;
  height: number;
  cover: Cover;
  /** Boxes already taken. */
  taken: [number, number, number, number][];
  selected: number;
  text: OverlayText["topic"];
  measure(name: string, sub: boolean): number;
}

/** Which topic titles show and where: larger topics first, calm sub-topics last. */
export function placeTitles(input: TitleInput): PlacedTitle[] {
  const { scene, suns, zoom, cover } = input;
  const right = input.width - cover.right;
  const bottom = input.height - cover.bottom;
  const order = scene.topics.map((topic, t) => ({
    t,
    chosen: topic.node === input.selected,
    sub: input.text(t).sub,
    members: topic.members.length,
    extent: topic.extent,
  }));
  order.sort((a, b) => Number(b.chosen) - Number(a.chosen) || Number(a.sub) - Number(b.sub) ||
    b.members - a.members || a.t - b.t);
  const most = Math.max(MIN_TITLES, Math.floor((right * bottom) / AREA_PER_TITLE));
  const taken = [...input.taken];
  const placed: PlacedTitle[] = [];
  for (const { t, sub, extent } of order) {
    if (placed.length >= most) break;
    // A topic that a filter leaves out has no title.
    if (scene.nodes[scene.topics[t]!.node * NODE_STRIDE + 7]! >= FILTERED_OUT) continue;
    const [x, y] = suns[t]!;
    const name = input.text(t).name;
    const width = input.measure(name, sub) + 12;
    const height = 20;
    const top = y + Math.max(16, (extent * TILT + 4) * zoom);
    const box: [number, number, number, number] = [x - width / 2, top, width, height];
    if (box[0] < 2 || box[1] < 2 || box[0] + width > right - 2 || top + height > bottom - 2) continue;
    if (taken.some((o) => box[0] < o[0] + o[2] && o[0] < box[0] + width && box[1] < o[1] + o[3] && o[1] < top + height)) {
      continue;
    }
    taken.push(box);
    placed.push({ topic: t, box });
  }
  return placed;
}

export function drawOverlay(
  ctx: CanvasRenderingContext2D,
  scene: LivingScene,
  frame: LivingFrame,
  colors: LivingColors,
  text: OverlayText,
  options: { glow: boolean; selected: number; font: string; cover: Cover },
): PlacedTitle[] {
  const { camera, width, height, dpr, phase, offsets } = frame;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  if (!scene.count) return [];
  const cx = (0 - camera.x) * camera.z + width / 2;
  const cy = (0 - camera.y) * camera.z + height / 2;
  if (options.glow && colors.glow) {
    const reach = 60 * Math.max(0.6, Math.min(camera.z, 4));
    const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, reach);
    gradient.addColorStop(0, colors.glow);
    gradient.addColorStop(1, colors.glowEdge);
    ctx.fillStyle = gradient;
    ctx.fillRect(cx - reach, cy - reach, reach * 2, reach * 2);
  }
  ctx.textAlign = "center";
  ctx.lineJoin = "round";
  ctx.font = `500 12px ${options.font}`;
  ctx.strokeStyle = colors.ink;
  ctx.fillStyle = colors.ink;
  ctx.lineWidth = 1;
  // Topic titles stay off the year labels.
  const yearBoxes: [number, number, number, number][] = [];
  for (const ring of scene.rings) {
    ctx.globalAlpha = 0.16;
    ctx.beginPath();
    ctx.ellipse(cx, cy, ring.radius * camera.z, ring.radius * camera.z * TILT, 0, 0, TAU);
    ctx.stroke();
    ctx.globalAlpha = 0.6;
    const label = text.before(ring.year);
    const y = cy - ring.radius * camera.z * TILT - 6;
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = 3;
    ctx.strokeStyle = colors.ground;
    ctx.strokeText(label, cx, y);
    ctx.globalAlpha = 0.65;
    ctx.fillStyle = colors.ink;
    ctx.fillText(label, cx, y);
    ctx.strokeStyle = colors.ink;
    ctx.lineWidth = 1;
    const half = ctx.measureText(label).width / 2 + 4;
    yearBoxes.push([cx - half, y - 13, half * 2, 18]);
  }
  const place = (i: number): [number, number] => {
    const at = nodePosition(scene, i, phase, [0, 0]);
    return [
      (at[0] + offsets[i * 2]! - camera.x) * camera.z + width / 2,
      (at[1] + offsets[i * 2 + 1]! - camera.y) * camera.z + height / 2,
    ];
  };
  const [nx, ny] = place(0);
  ctx.globalAlpha = 0.8;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(nx, ny, 6, 0, TAU);
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.font = `500 13px ${options.font}`;
  ctx.lineWidth = 4;
  ctx.strokeStyle = colors.ground;
  ctx.strokeText(text.newest, nx, ny - 12);
  ctx.fillText(text.newest, nx, ny - 12);
  const font = (sub: boolean) => `${sub ? 500 : 600} ${sub ? 12 : 14}px ${options.font}`;
  const half = ctx.measureText(text.newest).width / 2 + 4;
  const titles = placeTitles({
    scene,
    suns: scene.topics.map((topic) => place(topic.node)),
    zoom: camera.z,
    width,
    height,
    cover: options.cover,
    taken: [[nx - half, ny - 28, half * 2, 20], ...yearBoxes],
    selected: options.selected,
    text: text.topic,
    measure: (name, sub) => {
      ctx.font = font(sub);
      return ctx.measureText(name).width;
    },
  });
  for (const { topic, box } of titles) {
    const { name, sub } = text.topic(topic);
    ctx.font = font(sub);
    ctx.globalAlpha = sub ? 0.65 : 1;
    const x = box[0] + box[2] / 2;
    ctx.strokeText(name, x, box[1] + 15);
    ctx.fillText(name, x, box[1] + 15);
  }
  ctx.globalAlpha = 1;
  if (options.selected >= 0 && options.selected < scene.count) {
    const [x, y] = place(options.selected);
    ctx.strokeStyle = colors.hot;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(10, 8 * camera.z), 0, TAU);
    ctx.stroke();
  }
  return titles;
}
