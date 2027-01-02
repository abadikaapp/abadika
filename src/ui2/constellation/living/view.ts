/** What a renderer needs to draw one frame. Shared by WebGL2, Canvas 2D and the overlay. */
import { HUES, type LivingScene } from "./layout.js";

export interface LivingCamera {
  x: number;
  y: number;
  z: number;
}

export interface LivingFrame {
  readonly camera: LivingCamera;
  /** CSS pixels of the map area. */
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
  /** Seconds of motion; stands still in Light. */
  readonly phase: number;
  /** Two floats per node: how far a pulled point is from its place. */
  readonly offsets: Float32Array;
  /** How far new lines have faded in, 0 to 1. */
  readonly fade: number;
}

/** The look's colours, read from the `--map-*` tokens. */
export interface LivingColors {
  ground: string;
  live: string;
  raw: string;
  ink: string;
  hot: string;
  glow: string;
  glowEdge: string;
  dead: string;
  continues: string;
  supports: string;
  conflicts: string;
  white: string;
  /** One colour per topic, `HUES` of them. */
  hues: string[];
}

export interface LivingRenderer {
  resize(width: number, height: number, dpr: number): void;
  draw(frame: LivingFrame): void;
  /** Pulled points changed: upload them. */
  offsetsChanged(ids: Iterable<number>, offsets: Float32Array): void;
  /** Point kinds changed (filter): upload only the touched rows and lines. */
  filterChanged(ids: Iterable<number>, scene: LivingScene): void;
  destroy(): void;
}

export type RendererFactory = (
  canvas: HTMLCanvasElement,
  scene: LivingScene,
  colors: LivingColors,
  onLost: () => void,
) => LivingRenderer | null;

export function readLivingColors(element: Element): LivingColors {
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  const token = (name: string): string => style?.getPropertyValue(name).trim() ?? "";
  return {
    ground: token("--map-ground"),
    live: token("--map-live"),
    raw: token("--map-raw"),
    ink: token("--map-ink"),
    hot: token("--map-hot"),
    glow: token("--map-glow"),
    glowEdge: token("--map-glow-edge"),
    dead: token("--map-dead"),
    white: token("--map-sun-core"),
    continues: token("--map-continues"),
    supports: token("--map-supports"),
    conflicts: token("--map-conflicts"),
    hues: Array.from({ length: HUES }, (_, i) => token(`--map-hue-${i}`)),
  };
}
