import { MAX_ZOOM, MIN_ZOOM, type AtlasView } from '@plyr/next-core/atlas/view';

// These run on the UI thread inside gesture and frame worklets, so each one is a worklet and
// computes the view scale itself (core's viewScale: 42% of the short side per unit of zoom).

/** pixels per data unit */
function scaleOf(view: AtlasView, width: number, height: number): number {
  'worklet';
  return Math.min(width, height) * 0.42 * view.zoom;
}

/** where data (0, 0) lands on screen */
function originOf(view: AtlasView, width: number, height: number, scale: number): [number, number] {
  'worklet';
  return [width / 2 + view.panX * scale, height / 2 + view.panY * scale];
}

/** the view scaled by `factor` about the screen point (fx, fy), which stays put, within the zoom limits */
export function zoomAbout(view: AtlasView, factor: number, fx: number, fy: number, width: number, height: number): AtlasView {
  'worklet';
  const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, view.zoom * factor));
  const s = scaleOf(view, width, height);
  const [cx, cy] = originOf(view, width, height, s);
  // the data point under the fingers, held under them at the new scale
  const px = (fx - cx) / s;
  const py = (fy - cy) / s;
  const next = s * (zoom / view.zoom);
  return { zoom, panX: (fx - px * next - width / 2) / next, panY: (fy - py * next - height / 2) / next };
}

/** the view moved by a drag of (dx, dy) screen pixels */
export function panView(view: AtlasView, dx: number, dy: number, width: number, height: number): AtlasView {
  'worklet';
  const s = scaleOf(view, width, height);
  return { zoom: view.zoom, panX: view.panX + dx / s, panY: view.panY + dy / s };
}

/**
 * How the map drawn for `drawn` has to move to show `now`: a point drawn at p shows at t + k·p.
 * The UI thread applies this to the recorded picture every frame, so gestures never wait on a redraw.
 */
export interface Shift { k: number; tx: number; ty: number }

export function shiftBetween(drawn: AtlasView, now: AtlasView, width: number, height: number): Shift {
  'worklet';
  const sd = scaleOf(drawn, width, height);
  const sn = scaleOf(now, width, height);
  const [dx, dy] = originOf(drawn, width, height, sd);
  const [nx, ny] = originOf(now, width, height, sn);
  const k = sn / sd;
  return { k, tx: nx - dx * k, ty: ny - dy * k };
}

/** true once the shifted drawing would show an edge past its overscan, or has been scaled enough that its level of detail is off */
export function strayed(shift: Shift, width: number, height: number, overscan: number): boolean {
  'worklet';
  if (shift.k < 0.7 || shift.k > 1.45) return true;
  const ox = width * overscan * 0.9;
  const oy = height * overscan * 0.9;
  return -shift.tx / shift.k < -ox || (width - shift.tx) / shift.k > width + ox
    || -shift.ty / shift.k < -oy || (height - shift.ty) / shift.k > height + oy;
}

/** the view, moved so the middle of the screen stays over the catalog; the same object when it already does */
export function keepOnMap(view: AtlasView, bounds: { x0: number; x1: number; y0: number; y1: number }): AtlasView {
  'worklet';
  const panX = Math.max(-bounds.x1, Math.min(-bounds.x0, view.panX));
  const panY = Math.max(-bounds.y1, Math.min(-bounds.y0, view.panY));
  return panX === view.panX && panY === view.panY ? view : { ...view, panX, panY };
}

/** the view between `from` and `to` for an eased zoom about (fx, fy): zoom moves geometrically and the focal point stays put */
export function zoomBetween(from: AtlasView, to: AtlasView, t: number, fx: number, fy: number, width: number, height: number): AtlasView {
  'worklet';
  const e = 1 - (1 - t) ** 3;
  const zoom = from.zoom * (to.zoom / from.zoom) ** e;
  return zoomAbout(from, zoom / from.zoom, fx, fy, width, height);
}

export const sameView = (a: AtlasView, b: AtlasView) => {
  'worklet';
  return a.zoom === b.zoom && a.panX === b.panX && a.panY === b.panY;
};
