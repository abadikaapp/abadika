/**
 * MP-WP43: pulling points and letting go, with the spring values of the visual
 * reference. Pure numbers; the engine asks for a step and uploads what moved.
 */
import { nodePosition, type LivingScene } from "./layout.js";

const STEP = 0.008;
const NEIGHBOUR_REACH = 26;

export interface Pull {
  readonly node: number;
  /** Share of the movement per node; 1 for the one held. */
  readonly shares: Map<number, number>;
  dx: number;
  dy: number;
}

export function grab(scene: LivingScene, node: number, phase: number): Pull {
  const at: [number, number] = [0, 0];
  const [x, y] = nodePosition(scene, node, phase, [0, 0]);
  const shares = new Map<number, number>();
  for (let i = 0; i < scene.count; i += 1) {
    nodePosition(scene, i, phase, at);
    const distance = Math.hypot(at[0] - x, at[1] - y);
    if (i === node) shares.set(i, 1);
    else if (distance < NEIGHBOUR_REACH) shares.set(i, Math.max(0.1, 0.55 * (1 - distance / NEIGHBOUR_REACH)));
  }
  return { node, shares, dx: 0, dy: 0 };
}

/**
 * Moves every active point for `seconds`. A point is pulled towards its share
 * of the drag; after letting go it swings past its place and settles, then
 * leaves the active set.
 */
export function stepSprings(
  active: Map<number, [number, number]>,
  offsets: Float32Array,
  pull: Pull | null,
  seconds: number,
): void {
  const steps = Math.max(1, Math.round(seconds / STEP));
  const h = seconds / steps;
  for (let step = 0; step < steps; step += 1) {
    for (const [node, velocity] of active) {
      const share = pull?.shares.get(node) ?? 0;
      const tx = share ? pull!.dx * share : 0;
      const ty = share ? pull!.dy * share : 0;
      const stiffness = share === 1 ? 900 : share ? 160 : 70;
      const damping = share === 1 ? 50 : share ? 11 : 5.2;
      const o = node * 2;
      velocity[0] += ((tx - offsets[o]!) * stiffness - velocity[0] * damping) * h;
      velocity[1] += ((ty - offsets[o + 1]!) * stiffness - velocity[1] * damping) * h;
      offsets[o] = offsets[o]! + velocity[0] * h;
      offsets[o + 1] = offsets[o + 1]! + velocity[1] * h;
    }
  }
}

/** Removes points that have come to rest; returns their ids. */
export function settle(active: Map<number, [number, number]>, offsets: Float32Array): number[] {
  const rested: number[] = [];
  for (const [node, velocity] of active) {
    const o = node * 2;
    if (Math.hypot(velocity[0], velocity[1]) < 0.4 && Math.hypot(offsets[o]!, offsets[o + 1]!) < 0.1) {
      offsets[o] = 0;
      offsets[o + 1] = 0;
      active.delete(node);
      rested.push(node);
    }
  }
  return rested;
}
