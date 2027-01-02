/**
 * MP-WP43: what is drawn above the points, the same in both ways of drawing:
 * the warm middle, the year rings, "Newest chat" and the chosen point.
 */
import { TILT, nodePosition, type LivingScene } from "./layout.js";
import type { LivingColors, LivingFrame } from "./view.js";

const TAU = Math.PI * 2;

export interface OverlayText {
  newest: string;
  before(year: number): string;
}

export function drawOverlay(
  ctx: CanvasRenderingContext2D,
  scene: LivingScene,
  frame: LivingFrame,
  colors: LivingColors,
  text: OverlayText,
  options: { glow: boolean; selected: number; font: string },
): void {
  const { camera, width, height, dpr, phase, offsets } = frame;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  if (!scene.count) return;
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
  for (const ring of scene.rings) {
    ctx.globalAlpha = 0.16;
    ctx.beginPath();
    ctx.ellipse(cx, cy, ring.radius * camera.z, ring.radius * camera.z * TILT, 0, 0, TAU);
    ctx.stroke();
    ctx.globalAlpha = 0.6;
    ctx.fillText(text.before(ring.year), cx, cy - ring.radius * camera.z * TILT - 6);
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
  if (options.selected >= 0 && options.selected < scene.count) {
    const [x, y] = place(options.selected);
    ctx.strokeStyle = colors.hot;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(10, 8 * camera.z), 0, TAU);
    ctx.stroke();
  }
}
