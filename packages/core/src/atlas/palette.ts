/** Small colour and easing helpers the atlas shares across clients. */

export type Rgb = [number, number, number];

export function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}
export function fadeIn(value: number, start: number, range: number): number {
  return clamp01((value - start) / range);
}
export function fadeOut(value: number, start: number, range: number): number {
  return 1 - clamp01((value - start) / range);
}
export function rgba(rgb: Rgb, a: number): string {
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
}
