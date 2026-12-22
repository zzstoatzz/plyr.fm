import { clampZoom, viewScale, type AtlasView } from '@plyr/next-core/atlas/view';

/** zoom by `factor` with the spot under (fx, fy) staying put, within the zoom limits */
export function pinchBy(view: AtlasView, factor: number, fx: number, fy: number, width: number, height: number): AtlasView {
  const next = { ...view, zoom: clampZoom(view.zoom * factor) };
  const drift = 1 / viewScale(next, width, height) - 1 / viewScale(view, width, height);
  return { zoom: next.zoom, panX: view.panX + (fx - width / 2) * drift, panY: view.panY + (fy - height / 2) * drift };
}

export function panBy(view: AtlasView, dx: number, dy: number, width: number, height: number): AtlasView {
  const scale = viewScale(view, width, height);
  return { ...view, panX: view.panX + dx / scale, panY: view.panY + dy / scale };
}

/** true once the screen would show past what was put on the map for `drawn`, or the zoom has moved on from its detail */
export function strayed(drawn: AtlasView, view: AtlasView, width: number, height: number, overscan: number): boolean {
  const s = view.zoom / drawn.zoom;
  if (s < 0.77 || s > 1.3) return true;
  // how much of the drawn area each screen edge still has to spare, as shares of the screen
  const scale = viewScale(drawn, width, height);
  const reach = 0.5 + overscan * 0.85;
  return Math.abs((view.panX - drawn.panX) * scale) / width + 0.5 / s > reach
    || Math.abs((view.panY - drawn.panY) * scale) / height + 0.5 / s > reach;
}

/** the camera between `from` and `to`, eased, for a double tap or the zoom buttons: whatever spot stays put does so all the way */
export function between(from: AtlasView, to: AtlasView, t: number): AtlasView {
  const e = 1 - (1 - t) ** 3;
  const mix = (a: number, b: number) => a + (b - a) * e;
  const zoom = mix(from.zoom, to.zoom);
  return { zoom, panX: mix(from.panX * from.zoom, to.panX * to.zoom) / zoom, panY: mix(from.panY * from.zoom, to.panY * to.zoom) / zoom };
}

/** the view, moved so the middle of the screen stays over the catalog; the same object when it already does */
export function keepOnMap(view: AtlasView, bounds: { x0: number; x1: number; y0: number; y1: number }): AtlasView {
  const panX = Math.max(-bounds.x1, Math.min(-bounds.x0, view.panX));
  const panY = Math.max(-bounds.y1, Math.min(-bounds.y0, view.panY));
  return panX === view.panX && panY === view.panY ? view : { ...view, panX, panY };
}
