import type { AtlasView } from './view.ts';

/** The smooth path between two views (van Wijk & Nuij): pulls back before a long trip so the destination never whips past. */
export function flight(from: AtlasView, to: AtlasView): { length: number; at: (t: number) => AtlasView } {
  const w0 = 2 / from.zoom;
  const w1 = 2 / to.zoom;
  const dx = to.panX - from.panX;
  const dy = to.panY - from.panY;
  const d2 = dx * dx + dy * dy;
  const rho = 1.3;
  if (d2 < 1e-9) {
    const s = Math.log(w1 / w0) / rho;
    return { length: Math.abs(s), at: t => ({ zoom: 2 / (w0 * Math.exp(rho * t * s)), panX: from.panX + dx * t, panY: from.panY + dy * t }) };
  }
  const d = Math.sqrt(d2);
  const r2 = rho * rho;
  const b0 = (w1 * w1 - w0 * w0 + r2 * r2 * d2) / (2 * w0 * r2 * d);
  const b1 = (w1 * w1 - w0 * w0 - r2 * r2 * d2) / (2 * w1 * r2 * d);
  const r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0);
  const r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1);
  const S = (r1 - r0) / rho;
  return {
    length: Math.abs(S),
    at: t => {
      if (t >= 1) return { zoom: to.zoom, panX: to.panX, panY: to.panY };
      const s = t * S;
      const u = (w0 / (r2 * d)) * (Math.cosh(r0) * Math.tanh(rho * s + r0) - Math.sinh(r0));
      return { zoom: 2 / ((w0 * Math.cosh(r0)) / Math.cosh(rho * s + r0)), panX: from.panX + u * dx, panY: from.panY + u * dy };
    }
  };
}
