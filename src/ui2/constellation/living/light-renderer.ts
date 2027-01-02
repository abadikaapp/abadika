/** MP-WP43 Light: the same points on Canvas 2D, no glow, drawn only when something changes. */
import { NODE_STRIDE, nearness, nodePosition, screenRadius } from "./layout.js";
import type { RendererFactory } from "./view.js";

const SHADES = 12;
const TAU = Math.PI * 2;

export const createLightRenderer: RendererFactory = (canvas, scene, colors) => {
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) return null;
  const at: [number, number] = [0, 0];
  return {
    resize(width, height, dpr) {
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
    },
    draw({ camera, width, height, dpr, phase, offsets }) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalAlpha = 1;
      ctx.fillStyle = colors.ground;
      ctx.fillRect(0, 0, width, height);
      // One path per shade keeps 100,000 points to a handful of fills.
      const shades = Array.from({ length: SHADES }, () => [] as number[]);
      for (let i = 0; i < scene.count; i += 1) {
        nodePosition(scene, i, phase, at);
        const x = (at[0] + offsets[i * 2]! - camera.x) * camera.z + width / 2;
        const y = (at[1] + offsets[i * 2 + 1]! - camera.y) * camera.z + height / 2;
        if (x < -4 || y < -4 || x > width + 4 || y > height + 4) continue;
        const near = nearness(scene, i);
        const radius = screenRadius(scene.nodes[i * NODE_STRIDE + 6]!, camera.z, near);
        shades[Math.min(SHADES - 1, Math.floor(near * near * SHADES))]!.push(x, y, radius);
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
      ctx.globalAlpha = 1;
    },
    offsetsChanged() {},
    destroy() {
      canvas.width = 0;
      canvas.height = 0;
    },
  };
};
