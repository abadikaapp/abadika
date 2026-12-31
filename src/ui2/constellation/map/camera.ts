import type { Bounds } from "./layout.js";

export interface CameraState {
  /** World X coordinate at the center of the viewport. */
  x: number;
  /** World Y coordinate at the center of the viewport. */
  y: number;
  /** CSS pixels per world unit. */
  zoom: number;
}

export interface Viewport {
  width: number;
  height: number;
}

export interface ZoomLimits {
  minZoom: number;
  maxZoom: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export const DEFAULT_MAX_ZOOM = 4.0;
export const DEFAULT_FIT_PADDING = 56;

export function clampZoom(zoom: number, limits: ZoomLimits): number {
  if (!Number.isFinite(zoom)) return limits.minZoom;
  return Math.max(limits.minZoom, Math.min(limits.maxZoom, zoom));
}

export function worldToScreen(
  camera: CameraState,
  viewport: Viewport,
  wx: number,
  wy: number,
): Point2D {
  return {
    x: (wx - camera.x) * camera.zoom + viewport.width / 2,
    y: (wy - camera.y) * camera.zoom + viewport.height / 2,
  };
}

export function screenToWorld(
  camera: CameraState,
  viewport: Viewport,
  sx: number,
  sy: number,
): Point2D {
  const z = camera.zoom > 0 ? camera.zoom : 1;
  return {
    x: (sx - viewport.width / 2) / z + camera.x,
    y: (sy - viewport.height / 2) / z + camera.y,
  };
}

/** Zoom by `factor` while keeping the world point under `(sx, sy)` fixed on screen. */
export function zoomAtPoint(
  camera: CameraState,
  viewport: Viewport,
  sx: number,
  sy: number,
  factor: number,
  limits: ZoomLimits,
): CameraState {
  const anchor = screenToWorld(camera, viewport, sx, sy);
  const nextZoom = clampZoom(camera.zoom * factor, limits);
  return {
    x: anchor.x - (sx - viewport.width / 2) / nextZoom,
    y: anchor.y - (sy - viewport.height / 2) / nextZoom,
    zoom: nextZoom,
  };
}

/** Pan camera by a screen-pixel delta `(dx, dy)` (dragging right moves world right). */
export function panByScreen(camera: CameraState, dx: number, dy: number): CameraState {
  const z = camera.zoom > 0 ? camera.zoom : 1;
  return {
    x: camera.x - dx / z,
    y: camera.y - dy / z,
    zoom: camera.zoom,
  };
}

export function computeZoomLimits(bounds: Bounds, viewport: Viewport): ZoomLimits {
  const bw = Math.max(1, bounds.maxX - bounds.minX);
  const bh = Math.max(1, bounds.maxY - bounds.minY);
  const vw = Math.max(1, viewport.width - DEFAULT_FIT_PADDING * 2);
  const vh = Math.max(1, viewport.height - DEFAULT_FIT_PADDING * 2);
  const fit = Math.min(vw / bw, vh / bh);
  const minZoom = Math.max(0.01, Math.min(0.15, fit * 0.55));
  const maxZoom = Math.max(DEFAULT_MAX_ZOOM, fit * 2);
  return { minZoom, maxZoom };
}

export function fitBounds(
  bounds: Bounds,
  viewport: Viewport,
  limits: ZoomLimits,
  padding = DEFAULT_FIT_PADDING,
): CameraState {
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  const bw = Math.max(1, bounds.maxX - bounds.minX);
  const bh = Math.max(1, bounds.maxY - bounds.minY);
  const availW = Math.max(1, viewport.width - padding * 2);
  const availH = Math.max(1, viewport.height - padding * 2);
  const rawZoom = Math.min(availW / bw, availH / bh);
  return {
    x: cx,
    y: cy,
    zoom: clampZoom(rawZoom, limits),
  };
}

/** World-space bounds visible in the viewport, expanded by `marginPx` on every side. */
export function visibleWorldBounds(
  camera: CameraState,
  viewport: Viewport,
  marginPx = 40,
): Bounds {
  const tl = screenToWorld(camera, viewport, -marginPx, -marginPx);
  const br = screenToWorld(camera, viewport, viewport.width + marginPx, viewport.height + marginPx);
  return {
    minX: Math.min(tl.x, br.x),
    minY: Math.min(tl.y, br.y),
    maxX: Math.max(tl.x, br.x),
    maxY: Math.max(tl.y, br.y),
  };
}

/** Ease-out interpolation between two camera states (logarithmic zoom for natural feel). */
export function lerpCamera(from: CameraState, to: CameraState, t: number): CameraState {
  const clamped = Math.max(0, Math.min(1, t));
  const eased = 1 - Math.pow(1 - clamped, 3);
  const zFrom = Math.max(1e-4, from.zoom);
  const zTo = Math.max(1e-4, to.zoom);
  const zoom = zFrom * Math.pow(zTo / zFrom, eased);
  return {
    x: from.x + (to.x - from.x) * eased,
    y: from.y + (to.y - from.y) * eased,
    zoom,
  };
}

export function camerasClose(a: CameraState, b: CameraState): boolean {
  return (
    Math.abs(a.x - b.x) < 0.25 &&
    Math.abs(a.y - b.y) < 0.25 &&
    Math.abs(a.zoom - b.zoom) / Math.max(1e-4, a.zoom) < 0.002
  );
}
