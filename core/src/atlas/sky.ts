import type { Rgb } from './palette.ts';

/**
 * The map's colour is a place, not a category: hue drifts across it, so neighbours are always close in
 * colour and a rebuild that keeps tracks in place keeps their colours too.
 */
export function hueAt(x: number, y: number): number {
  return (255 + 150 * x + 55 * y + 720) % 360;
}

/** clients draw the drift in this many colours */
export const HUES = 36;
export const hueStep = (x: number, y: number) => Math.round((hueAt(x, y) / 360) * HUES) % HUES;

export function oklch(l: number, c: number, h: number): Rgb {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S, -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S, -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S];
  return lin.map(v => Math.round(255 * Math.min(1, Math.max(0, v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)))) as Rgb;
}

export interface Fog { x: number; y: number; size: number; pixels: number; rgba: Uint8ClampedArray<ArrayBuffer> }

/** Soft light where tracks gather, following their real outline. Worked out once; clients draw it as one image. */
export function fog(xs: ArrayLike<number>, ys: ArrayLike<number>, dark: boolean, pixels = 256): Fog {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < xs.length; i++) {
    x0 = Math.min(x0, xs[i]); x1 = Math.max(x1, xs[i]); y0 = Math.min(y0, ys[i]); y1 = Math.max(y1, ys[i]);
  }
  const pad = 0.3;
  const size = Math.max(x1 - x0, y1 - y0) + pad * 2;
  const x = (x0 + x1 - size) / 2;
  const y = (y0 + y1 - size) / 2;
  let near = new Float32Array(pixels * pixels);
  for (let i = 0; i < xs.length; i++) near[Math.floor(((ys[i] - y) / size) * pixels) * pixels + Math.floor(((xs[i] - x) / size) * pixels)]++;
  let wide = near.slice();
  near = blur(near, pixels, 3);
  wide = blur(wide, pixels, 9);
  const top = (v: Float32Array) => v.reduce((m, e) => Math.max(m, e), 1e-6);
  const topNear = top(near);
  const topWide = top(wide);
  const rgba = new Uint8ClampedArray(pixels * pixels * 4);
  for (let k = 0; k < near.length; k++) {
    const mx = x + ((k % pixels) / pixels) * size;
    const my = y + (Math.floor(k / pixels) / pixels) * size;
    const c = dark ? oklch(0.6, 0.13, hueAt(mx, my)) : oklch(0.82, 0.09, hueAt(mx, my));
    rgba.set(c, k * 4);
    const light = 0.5 * Math.pow(wide[k] / topWide, 0.62) + 0.5 * Math.pow(near[k] / topNear, 0.7);
    rgba[k * 4 + 3] = 255 * light;
  }
  return { x, y, size, pixels, rgba };
}

/** three box blurs, close to a gaussian */
function blur(values: Float32Array, n: number, radius: number): Float32Array<ArrayBuffer> {
  let from = Float32Array.from(values);
  let to = new Float32Array(values.length);
  for (let pass = 0; pass < 6; pass++) {
    const step = pass % 2 ? n : 1;
    const row = pass % 2 ? 1 : n;
    for (let r = 0; r < n; r++) {
      let sum = 0;
      for (let k = -radius; k <= radius; k++) if (k >= 0) sum += from[r * row + k * step];
      for (let k = 0; k < n; k++) {
        to[r * row + k * step] = sum / (2 * radius + 1);
        if (k - radius >= 0) sum -= from[r * row + (k - radius) * step];
        if (k + radius + 1 < n) sum += from[r * row + (k + radius + 1) * step];
      }
    }
    [from, to] = [to, from];
  }
  return from;
}
