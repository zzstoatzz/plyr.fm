import type { AtlasSheet } from '@plyr/next-core/atlas/types';

const CORNER = 0.2;
const SHARP = 256;

/** where a picture sits on a canvas */
export interface Picture { cv: HTMLCanvasElement; x: number; y: number; size: number }

/**
 * Every cover on the map from one small sheet, so the whole catalog has its art on the first frame, and a
 * sharp copy of each one that's drawn big enough to need it.
 */
export class Covers {
  /** the sheet at full, half and quarter size: shrinking a 64px cell straight to 8px shimmers */
  private levels: HTMLCanvasElement[] = [];
  private cell = 0;
  private cols = 1;
  private spot = new Map<string, number>();
  private sharp = new Map<string, HTMLCanvasElement | null>();
  private waiting = 0;

  constructor(private changed: () => void, private sharpUrl: (url: string, px: number) => string | Promise<CanvasImageSource>) {}

  async load(sheet: AtlasSheet): Promise<void> {
    const image = new Image();
    image.src = sheet.src;
    await image.decode();
    this.cell = sheet.cell;
    this.cols = sheet.cols;
    this.spot = new Map(sheet.urls.map((url, i) => [url, i]));
    for (let size = sheet.cell; size >= 16; size /= 2) {
      const cv = document.createElement('canvas');
      cv.width = sheet.cols * size;
      cv.height = Math.ceil(sheet.urls.length / sheet.cols) * size;
      const g = cv.getContext('2d')!;
      g.imageSmoothingQuality = 'high';
      sheet.urls.forEach((_, i) => {
        const x = (i % sheet.cols) * size;
        const y = Math.floor(i / sheet.cols) * size;
        g.save();
        g.beginPath();
        g.roundRect(x + 0.5, y + 0.5, size - 1, size - 1, size * CORNER);
        g.clip();
        g.drawImage(this.levels.at(-1) ?? image, x * (this.levels.length ? 2 : 1), y * (this.levels.length ? 2 : 1), size * (this.levels.length ? 2 : 1), size * (this.levels.length ? 2 : 1), x, y, size, size);
        g.restore();
      });
      this.levels.push(cv);
    }
    this.changed();
  }

  /** the art to draw at this many device pixels, or nothing when the track has none */
  picture(url: string, px: number): Picture | undefined {
    if (!url) return;
    const i = this.spot.get(url);
    // a cover newer than the sheet is fetched as soon as it's drawn as a cover at all
    if (px > (i === undefined ? 24 : this.cell * 1.15)) {
      const sharp = this.sharp.get(url);
      if (sharp) return { cv: sharp, x: 0, y: 0, size: SHARP };
      if (sharp === undefined && this.waiting < 8) this.fetch(url);
    }
    if (i === undefined || !this.levels.length) return;
    let level = 0;
    while (level + 1 < this.levels.length && this.cell / 2 ** (level + 1) >= px) level++;
    const size = this.cell / 2 ** level;
    return { cv: this.levels[level], x: (i % this.cols) * size, y: Math.floor(i / this.cols) * size, size };
  }

  private fetch(url: string): void {
    this.sharp.set(url, null);
    this.waiting++;
    const from = this.sharpUrl(url, SHARP);
    const image: Promise<CanvasImageSource> = typeof from === 'string'
      ? new Promise((done, fail) => { const img = new Image(); img.onload = () => done(img); img.onerror = fail; img.src = from; })
      : from;
    image.then(img => {
      const cv = document.createElement('canvas');
      cv.width = cv.height = SHARP;
      const g = cv.getContext('2d')!;
      g.beginPath();
      g.roundRect(1, 1, SHARP - 2, SHARP - 2, SHARP * CORNER);
      g.clip();
      g.drawImage(img, 0, 0, SHARP, SHARP);
      if (this.sharp.size > 160) this.sharp.delete(this.sharp.keys().next().value!);
      this.sharp.set(url, cv);
    }, () => {}).finally(() => { this.waiting--; this.changed(); });
  }
}
