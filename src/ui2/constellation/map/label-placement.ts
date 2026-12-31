import { worldToScreen, type CameraState, type Viewport } from "./camera.js";
import { dotScreenRadius, type MapLayout } from "./layout.js";
import { wrapWords } from "./titles.js";
import type { VisibilityState } from "./visibility.js";

export interface ScreenBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface PlacedLabel {
  nodeIndex: number;
  /** Full joined label text (single or multi-line). */
  text: string;
  /** One or two rendered lines (priority 0 wraps instead of truncating). */
  lines: string[];
  /** Anchor X coordinate matching `align`. */
  x: number;
  /** Vertical middle Y of the first line (subsequent lines step by `lineHeight`). */
  y: number;
  lineHeight: number;
  align: "center" | "left" | "right";
  box: ScreenBox;
  priority: number;
  alpha: number;
  /** True when placed with a protective backdrop so hovered/selected titles never disappear. */
  forced: boolean;
}

export interface LabelPlacementOptions {
  maxLabels?: number;
  fontSizePx?: number;
  dotPadPx?: number;
  labelPadPx?: number;
  /** Per node, how strongly its own title may show at this zoom (0 hides it). */
  noteAlpha?: Float32Array;
  /** In Focus: the point titles point away from, so no link runs through them. */
  radialFrom?: { x: number; y: number };
  reservedBoxes?: readonly ScreenBox[];
}

const GRID_CELL_PX = 48;

export function boxesIntersect(a: ScreenBox, b: ScreenBox): boolean {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
}

class ScreenBoxGrid {
  private readonly cells = new Map<number, ScreenBox[]>();

  private key(cx: number, cy: number): number {
    return (cx + 1024) * 4096 + (cy + 1024);
  }

  insert(box: ScreenBox): void {
    const x1 = Math.floor(box.x1 / GRID_CELL_PX);
    const x2 = Math.floor(box.x2 / GRID_CELL_PX);
    const y1 = Math.floor(box.y1 / GRID_CELL_PX);
    const y2 = Math.floor(box.y2 / GRID_CELL_PX);
    for (let cx = x1; cx <= x2; cx += 1) {
      for (let cy = y1; cy <= y2; cy += 1) {
        const k = this.key(cx, cy);
        let list = this.cells.get(k);
        if (!list) {
          list = [];
          this.cells.set(k, list);
        }
        list.push(box);
      }
    }
  }

  intersectsAny(box: ScreenBox): boolean {
    const x1 = Math.floor(box.x1 / GRID_CELL_PX);
    const x2 = Math.floor(box.x2 / GRID_CELL_PX);
    const y1 = Math.floor(box.y1 / GRID_CELL_PX);
    const y2 = Math.floor(box.y2 / GRID_CELL_PX);
    for (let cx = x1; cx <= x2; cx += 1) {
      for (let cy = y1; cy <= y2; cy += 1) {
        const list = this.cells.get(this.key(cx, cy));
        if (!list) continue;
        for (let i = 0; i < list.length; i += 1) {
          if (boxesIntersect(box, list[i])) return true;
        }
      }
    }
    return false;
  }

  countIntersections(box: ScreenBox): number {
    const seen = new Set<ScreenBox>();
    const x1 = Math.floor(box.x1 / GRID_CELL_PX);
    const x2 = Math.floor(box.x2 / GRID_CELL_PX);
    const y1 = Math.floor(box.y1 / GRID_CELL_PX);
    const y2 = Math.floor(box.y2 / GRID_CELL_PX);
    for (let cx = x1; cx <= x2; cx += 1) {
      for (let cy = y1; cy <= y2; cy += 1) {
        const list = this.cells.get(this.key(cx, cy));
        if (!list) continue;
        for (let i = 0; i < list.length; i += 1) {
          if (boxesIntersect(box, list[i])) seen.add(list[i]);
        }
      }
    }
    return seen.size;
  }
}

/**
 * Wrap a title into 1 or 2 balanced lines without dropping text (used for the
 * hovered or selected note so its full title is always readable).
 */
export function wrapFullTitle(
  title: string,
  measureText: (text: string) => number,
  maxLineWidthPx = 240,
): string[] {
  const flat = title.replace(/\s+/g, " ").trim();
  if (!flat) return [];
  if (measureText(flat) <= maxLineWidthPx) return [flat];
  const words = flat.split(" ");
  if (words.length <= 1) return [flat];
  // Pick the balanced word split minimizing max(width(line1), width(line2)).
  let bestSplit = 1;
  let bestMaxW = Number.POSITIVE_INFINITY;
  for (let i = 1; i < words.length; i += 1) {
    const l1 = words.slice(0, i).join(" ");
    const l2 = words.slice(i).join(" ");
    const maxW = Math.max(measureText(l1), measureText(l2));
    if (maxW < bestMaxW) {
      bestMaxW = maxW;
      bestSplit = i;
    }
  }
  return [words.slice(0, bestSplit).join(" "), words.slice(bestSplit).join(" ")];
}

/**
 * Place note titles on the Constellation map:
 * - Note titles show only as strongly as `noteAlpha` says, most linked first.
 * - Centred under the dot first, then above, right, left; hubs also try further out.
 * - Faded dots never block hovered/selected or neighbour titles.
 * - The hovered or selected note (priority 0) ALWAYS shows its full title (wrapped up to 2 lines).
 */
export function placeLabels(
  layout: MapLayout,
  camera: CameraState,
  viewport: Viewport,
  visibility: VisibilityState,
  measureText: (text: string) => number,
  options: LabelPlacementOptions = {},
): PlacedLabel[] {
  const fontSize = options.fontSizePx ?? 13;
  const dotPad = options.dotPadPx ?? 3;
  const labelPad = options.labelPadPx ?? 4;
  const maxLabels = options.maxLabels ?? 180;
  const vw = viewport.width;
  const vh = viewport.height;
  if (vw <= 0 || vh <= 0 || layout.nodes.length === 0) return [];

  const noteAlpha = options.noteAlpha;

  // Separate grids: faded dots never block priority 0/1 labels.
  const allDotGrid = new ScreenBoxGrid();
  const solidDotGrid = new ScreenBoxGrid();
  const labelGrid = new ScreenBoxGrid();
  if (options.reservedBoxes) {
    for (const box of options.reservedBoxes) {
      labelGrid.insert(box);
    }
  }

  interface Candidate {
    nodeIndex: number;
    sx: number;
    sy: number;
    sr: number;
    priority: number;
    degree: number;
    key: string;
  }

  const candidates: Candidate[] = [];
  const margin = 120;

  for (let i = 0; i < layout.nodes.length; i += 1) {
    if (visibility.mapHidden[i]) continue;
    const node = layout.nodes[i];
    const pt = worldToScreen(camera, viewport, node.x, node.y);
    const sr = dotScreenRadius(node.r, camera.zoom);
    if (
      pt.x + sr < -margin ||
      pt.x - sr > vw + margin ||
      pt.y + sr < -margin ||
      pt.y - sr > vh + margin
    ) {
      continue;
    }

    const dotBox: ScreenBox = {
      x1: pt.x - sr - dotPad,
      y1: pt.y - sr - dotPad,
      x2: pt.x + sr + dotPad,
      y2: pt.y + sr + dotPad,
    };
    allDotGrid.insert(dotBox);
    if (!visibility.mapDimmed[i]) {
      solidDotGrid.insert(dotBox);
    }

    if (pt.x < 4 || pt.x > vw - 4 || pt.y < 4 || pt.y > vh - 4) continue;

    let priority = 2;
    if (i === visibility.activeEdgeNodeIndex || i === visibility.focusRootIndex) {
      priority = 0;
    } else if (visibility.mapHighlighted[i]) {
      priority = 1;
    } else if (visibility.mapDimmed[i]) {
      continue;
    } else if (noteAlpha && noteAlpha[i] <= 0.02) {
      continue;
    }

    candidates.push({
      nodeIndex: i,
      sx: pt.x,
      sy: pt.y,
      sr,
      priority,
      degree: node.degree,
      key: node.key,
    });
  }

  candidates.sort(
    (a, b) =>
      a.priority - b.priority ||
      b.degree - a.degree ||
      (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );

  const ambientWidth = camera.zoom >= 1.2 ? 190 : 150;
  const lineHeight = fontSize + 3;
  const placed: PlacedLabel[] = [];

  interface SlotAttempt {
    x: number;
    y: number;
    align: "center" | "left" | "right";
    box: ScreenBox;
  }

  const buildSlots = (
    c: Candidate,
    width: number,
    totalH: number,
    clampInside: boolean,
    extra = 0,
  ): SlotAttempt[] => {
    const gap = c.sr + dotPad + 4 + extra;
    const clampXCenter = (cx: number): number =>
      clampInside
        ? Math.max(width / 2 + labelPad + 4, Math.min(vw - width / 2 - labelPad - 4, cx))
        : cx;
    const clampYTop = (top: number): number =>
      clampInside
        ? Math.max(labelPad + 4, Math.min(vh - totalH - labelPad - 4, top))
        : top;

    // 1. Centred below the dot (preferred)
    const belowCx = clampXCenter(c.sx);
    const belowTop = clampYTop(c.sy + gap);
    // 2. Centred above the dot
    const aboveCx = clampXCenter(c.sx);
    const aboveTop = clampYTop(c.sy - gap - totalH);
    // 3. Right of the dot
    const rightX = clampInside ? Math.min(vw - width - labelPad - 4, c.sx + gap) : c.sx + gap;
    const sideTop = clampYTop(c.sy - totalH / 2);
    // 4. Left of the dot
    const leftX = clampInside ? Math.max(width + labelPad + 4, c.sx - gap) : c.sx - gap;

    return [
      {
        x: belowCx,
        y: belowTop + lineHeight / 2,
        align: "center",
        box: {
          x1: belowCx - width / 2 - labelPad,
          y1: belowTop - labelPad / 2,
          x2: belowCx + width / 2 + labelPad,
          y2: belowTop + totalH + labelPad / 2,
        },
      },
      {
        x: aboveCx,
        y: aboveTop + lineHeight / 2,
        align: "center",
        box: {
          x1: aboveCx - width / 2 - labelPad,
          y1: aboveTop - labelPad / 2,
          x2: aboveCx + width / 2 + labelPad,
          y2: aboveTop + totalH + labelPad / 2,
        },
      },
      {
        x: rightX,
        y: sideTop + lineHeight / 2,
        align: "left",
        box: {
          x1: rightX - labelPad,
          y1: sideTop - labelPad / 2,
          x2: rightX + width + labelPad,
          y2: sideTop + totalH + labelPad / 2,
        },
      },
      {
        x: leftX,
        y: sideTop + lineHeight / 2,
        align: "right",
        box: {
          x1: leftX - width - labelPad,
          y1: sideTop - labelPad / 2,
          x2: leftX + labelPad,
          y2: sideTop + totalH + labelPad / 2,
        },
      },
    ];
  };

  /** Positions a little off the four sides, for the most linked notes. */
  const diagonalSlots = (c: Candidate, width: number, totalH: number, extra: number): SlotAttempt[] => {
    const gap = c.sr + dotPad + extra;
    const out: SlotAttempt[] = [];
    for (const [dx, dy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]] as const) {
      const x = c.sx + dx * gap;
      const top = dy > 0 ? c.sy + gap : c.sy - gap - totalH;
      const x1 = dx > 0 ? x : x - width;
      out.push({
        x,
        y: top + lineHeight / 2,
        align: dx > 0 ? "left" : "right",
        box: { x1: x1 - labelPad, y1: top - labelPad / 2, x2: x1 + width + labelPad, y2: top + totalH + labelPad / 2 },
      });
    }
    return out;
  };

  for (let i = 0; i < candidates.length && placed.length < maxLabels; i += 1) {
    const c = candidates[i];
    const node = layout.nodes[c.nodeIndex];

    const lines =
      c.priority === 0
        ? wrapFullTitle(node.title, measureText, 240)
        : wrapWords(node.title, measureText, options.radialFrom ? 170 : ambientWidth, c.priority === 1 || node.degree >= 4 ? 2 : 1);
    if (lines.length === 0 || !lines[0]) continue;
    const text = lines.join(" ");
    let width = 8;
    for (const line of lines) {
      const lw = measureText(line);
      if (lw > width) width = lw;
    }
    const totalH = lines.length * lineHeight;

    // Priority 0/1 ignore faded dots; ambient labels avoid every dot.
    const dotGrid = c.priority <= 1 ? solidDotGrid : allDotGrid;
    const tries = buildSlots(c, width, totalH, c.priority === 0);
    if ((c.priority === 2 && c.degree >= 2) || (c.priority > 0 && options.radialFrom)) {
      tries.push(...diagonalSlots(c, width, totalH, 4));
      for (const extra of c.degree >= 4 ? [12, 24, 40] : [12]) {
        tries.push(...buildSlots(c, width, totalH, false, extra), ...diagonalSlots(c, width, totalH, extra));
      }
    }
    if (options.radialFrom) {
      // Outermost position first: away from the focused note.
      const dx = c.sx - options.radialFrom.x;
      const dy = c.sy - options.radialFrom.y;
      const first = Math.abs(dy) > Math.abs(dx) * 0.7 ? (dy < 0 ? 1 : 0) : dx < 0 ? 3 : 2;
      tries.unshift(tries[first]);
    }

    let chosen: SlotAttempt | null = null;
    let forced = false;

    for (let t = 0; t < tries.length; t += 1) {
      const attempt = tries[t];
      const box = attempt.box;
      if (box.x1 < 2 || box.x2 > vw - 2 || box.y1 < 2 || box.y2 > vh - 2) continue;
      if (dotGrid.intersectsAny(box)) continue;
      if (labelGrid.intersectsAny(box)) continue;
      chosen = attempt;
      break;
    }

    // Bug fix: hovered or selected note MUST ALWAYS show its full title, even in dense clusters.
    if (!chosen && c.priority === 0) {
      const ownDot: ScreenBox = {
        x1: c.sx - c.sr - 2,
        y1: c.sy - c.sr - 2,
        x2: c.sx + c.sr + 2,
        y2: c.sy + c.sr + 2,
      };
      let bestScore = Number.POSITIVE_INFINITY;
      for (let t = 0; t < tries.length; t += 1) {
        const attempt = tries[t];
        const hitsOwn = boxesIntersect(attempt.box, ownDot) ? 100 : 0;
        const hitsDots = solidDotGrid.countIntersections(attempt.box) * 2;
        const hitsLabels = labelGrid.countIntersections(attempt.box) * 5;
        const score = hitsOwn + hitsDots + hitsLabels + t * 0.1;
        if (score < bestScore) {
          bestScore = score;
          chosen = attempt;
        }
      }
      forced = true;
    }

    if (!chosen) continue;
    labelGrid.insert(chosen.box);
    placed.push({
      nodeIndex: c.nodeIndex,
      text,
      lines,
      x: chosen.x,
      y: chosen.y,
      lineHeight,
      align: chosen.align,
      box: chosen.box,
      priority: c.priority,
      alpha: c.priority <= 1 ? 1 : 0.92 * (noteAlpha ? noteAlpha[c.nodeIndex] : 1),
      forced,
    });
  }

  return placed;
}
