/**
 * MP-WP43 and WP44 Light: the same points, states and lines on Canvas 2D, no
 * glow and no motion, drawn only when something changes.
 */
import {
  NODE_STRIDE, NODE_SUN, nearness, nodePosition, screenRadius, starRadius, FILTERED_OUT,
} from "./layout.js";
import { FRESH_LINE, LINE_BOW, lineInstances, lineShow } from "./lines.js";
import type { LivingColors, LivingFrame, RendererFactory } from "./view.js";

const SHADES = 12;
const TAU = Math.PI * 2;
/** Lower half and upper half of a "partly replaced" point, split on a diagonal. */
const HALF = Math.PI * 0.25;

/** `colour` part of the way to `other`; both are #rrggbb. */
function blend(colour: string, other: string, share: number): string {
  const part = (hex: string, at: number) => parseInt(hex.slice(at, at + 2), 16) || 0;
  const mix = [1, 3, 5].map((at) => Math.round(part(colour, at) + (part(other, at) - part(colour, at)) * share));
  return `#${mix.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

function drawLines(
  ctx: CanvasRenderingContext2D,
  lines: Float32Array,
  screen: (node: number) => [number, number],
  colors: LivingColors,
  { camera, width, height }: LivingFrame,
): void {
  for (let k = 0; k < lines.length; k += 4) {
    // Light does not animate: a new line is simply there.
    const kind = lines[k + 2]! % FRESH_LINE;
    const [ax, ay] = screen(lines[k]!);
    const [bx, by] = screen(lines[k + 1]!);
    if (Math.max(ax, bx) < -40 || Math.min(ax, bx) > width + 40 ||
        Math.max(ay, by) < -40 || Math.min(ay, by) > height + 40) continue;
    const length = Math.hypot(bx - ax, by - ay);
    const show = lineShow(length, lines[k + 3]!, camera.z);
    if (show <= 0) continue;
    const cx = (ax + bx) / 2 - (by - ay) * LINE_BOW;
    const cy = (ay + by) / 2 + (bx - ax) * LINE_BOW;
    const curve = () => {
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.quadraticCurveTo(cx, cy, bx, by);
      ctx.stroke();
    };
    ctx.lineWidth = kind === 0 ? 1 : kind === 2 ? 2.2 : 1.6;
    if (kind === 0) {
      ctx.globalAlpha = 0.18 * show;
      ctx.strokeStyle = colors.live;
      curve();
    } else if (kind === 2) {
      // Broken and dim at the replaced chat, solid and warm at its successor.
      const t = 0.55;
      const mx = ax + (cx - ax) * t;
      const my = ay + (cy - ay) * t;
      const ex = mx + (cx + (bx - cx) * t - mx) * t;
      const ey = my + (cy + (by - cy) * t - my) * t;
      ctx.globalAlpha = 0.75 * show;
      ctx.strokeStyle = blend(colors.dead, colors.hot, 0.25);
      ctx.setLineDash([4.4, 3.6]);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.quadraticCurveTo(mx, my, ex, ey);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 0.85 * show;
      ctx.strokeStyle = colors.hot;
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.quadraticCurveTo(cx + (bx - cx) * t, cy + (by - cy) * t, bx, by);
      ctx.stroke();
    } else if (kind === 4) {
      ctx.globalAlpha = 0.7 * show;
      ctx.strokeStyle = colors.conflicts;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      for (let i = 1; i < 20; i += 1) {
        const s = i / 20;
        const x = (1 - s) * (1 - s) * ax + 2 * (1 - s) * s * cx + s * s * bx;
        const y = (1 - s) * (1 - s) * ay + 2 * (1 - s) * s * cy + s * s * by;
        const side = (i % 2 ? 1 : -1) * 2.6 * Math.min(1, s / 0.15, (1 - s) / 0.15);
        ctx.lineTo(x - ((by - ay) / length) * side, y + ((bx - ax) / length) * side);
      }
      ctx.lineTo(bx, by);
      ctx.stroke();
    } else {
      ctx.globalAlpha = (kind === 1 ? 0.6 : 0.75) * show;
      ctx.strokeStyle = kind === 1 ? colors.continues : colors.supports;
      if (kind === 3) ctx.setLineDash([2.25, 2.75]);
      curve();
      ctx.setLineDash([]);
    }
  }
  ctx.globalAlpha = 1;
}

export const createLightRenderer: RendererFactory = (canvas, scene, colors) => {
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) return null;
  const at: [number, number] = [0, 0];
  let lines = lineInstances(scene);
  const tints = colors.hues.map((hue) => blend(hue, colors.live, 0.35));
  const suns = colors.hues.map((hue) => blend(hue, colors.white, 0.55));
  return {
    resize(width, height, dpr) {
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
    },
    draw(frame) {
      const { camera, width, height, dpr, phase, offsets } = frame;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalAlpha = 1;
      ctx.fillStyle = colors.ground;
      ctx.fillRect(0, 0, width, height);
      const screen = (i: number): [number, number] => {
        nodePosition(scene, i, phase, at);
        return [
          (at[0] + offsets[i * 2]! - camera.x) * camera.z + width / 2,
          (at[1] + offsets[i * 2 + 1]! - camera.y) * camera.z + height / 2,
        ];
      };
      // One path per shade keeps 100,000 points to a handful of fills.
      const shades = Array.from({ length: SHADES }, () => [] as number[]);
      const curated: number[] = [];
      const left: number[] = [];
      for (let i = 0; i < scene.count; i += 1) {
        const [x, y] = screen(i);
        if (x < -8 || y < -8 || x > width + 8 || y > height + 8) continue;
        const size = scene.nodes[i * NODE_STRIDE + 6]!;
        const kind = scene.nodes[i * NODE_STRIDE + 7]!;
        if (kind >= FILTERED_OUT) {
          left.push(x, y, kind % 8 ? starRadius(size, camera.z) : screenRadius(size, camera.z, nearness(scene, i)));
          continue;
        }
        if (kind % 8) {
          curated.push(x, y, starRadius(size, camera.z), kind);
          continue;
        }
        const near = nearness(scene, i);
        shades[Math.min(SHADES - 1, Math.floor(near * near * SHADES))]!.push(x, y, screenRadius(size, camera.z, near));
      }
      shades.forEach((points, shade) => {
        if (!points.length) return;
        const near2 = (shade + 0.5) / SHADES;
        const alpha = 0.28 + 0.72 * near2;
        ctx.globalAlpha = alpha;
        ctx.fillStyle = colors.raw;
        ctx.beginPath();
        for (let k = 0; k < points.length; k += 3) {
          const [x, y, r] = [points[k]!, points[k + 1]!, points[k + 2]!];
          if (r < 1.6) ctx.rect(x - r * 0.9, y - r * 0.9, r * 1.8, r * 1.8);
          else {
            ctx.moveTo(x + r, y);
            ctx.arc(x, y, r, 0, TAU);
          }
        }
        ctx.fill();
        // The newer the point, the warmer: the same blend as the moving map.
        ctx.globalAlpha = alpha * alpha * alpha * 0.6;
        ctx.fillStyle = colors.live;
        ctx.fill();
      });
      // What a filter leaves out stays as faint dots.
      ctx.globalAlpha = 0.12;
      ctx.fillStyle = colors.raw;
      ctx.beginPath();
      for (let k = 0; k < left.length; k += 3) {
        ctx.moveTo(left[k]! + left[k + 2]!, left[k + 1]!);
        ctx.arc(left[k]!, left[k + 1]!, left[k + 2]!, 0, TAU);
      }
      ctx.fill();
      drawLines(ctx, lines, screen, colors, frame);
      const disc = (x: number, y: number, r: number, from: number, to: number) => {
        ctx.beginPath();
        ctx.arc(x, y, r, from, to);
        ctx.fill();
      };
      for (let k = 0; k < curated.length; k += 4) {
        const [x, y, r, kind] = [curated[k]!, curated[k + 1]!, curated[k + 2]!, curated[k + 3]!];
        const state = kind % 8;
        const hue = Math.floor(kind / 8) % tints.length;
        ctx.globalAlpha = 1;
        if (state === NODE_SUN) {
          ctx.fillStyle = suns[hue]!;
          disc(x, y, r, 0, TAU);
        } else if (state === 3) {
          // A replaced chat: a dim ring around a faint core.
          ctx.fillStyle = ctx.strokeStyle = colors.dead;
          ctx.globalAlpha = 0.75;
          ctx.lineWidth = Math.max(1, r * 0.35);
          ctx.beginPath();
          ctx.arc(x, y, r * 1.3, 0, TAU);
          ctx.stroke();
          ctx.globalAlpha = 0.35;
          disc(x, y, r * 0.75, 0, TAU);
        } else {
          ctx.fillStyle = tints[hue]!;
          if (state === 2) {
            ctx.globalAlpha = 0.35;
            disc(x, y, r, -HALF, Math.PI - HALF);
            ctx.globalAlpha = 0.95;
            disc(x, y, r, Math.PI - HALF, Math.PI * 2 - HALF);
          } else disc(x, y, r, 0, TAU);
        }
      }
      ctx.globalAlpha = 1;
    },
    offsetsChanged() {},
    filterChanged(_ids, next) {
      lines = lineInstances(next);
    },
    destroy() {
      canvas.width = 0;
      canvas.height = 0;
    },
  };
};
