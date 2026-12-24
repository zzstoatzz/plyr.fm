import type { AtlasArtist } from '@plyr/next-core/atlas/types';
import { artworkSources } from '@plyr/next-core/artwork';

const IN_FLIGHT = 6;

// widths asked for: enough for a face at the usual zooms, and a sharper copy once one is drawn bigger than that
const SMALL = 192;
const LARGE = 320;

/** artist avatars for the atlas: loaded biggest-on-screen first, a few at a time, and kept as circle-cut sprites */
export class ArtistFaces {
  private images = new Map<string, { img: HTMLImageElement; width: number }>();
  private failed = new Set<string>();
  private loading = new Set<string>();
  private sprites = new Map<string, HTMLCanvasElement>();
  private wanted: { a: AtlasArtist; pr: number; width: number }[] = [];

  constructor(private onLoad: () => void) {}

  /** the face to draw at `px` device pixels across, or undefined while it loads or when there is none */
  face(a: AtlasArtist, pr: number, px: number): HTMLCanvasElement | undefined {
    const have = this.images.get(a.did);
    const width = px > SMALL ? LARGE : SMALL;
    if (a.avatar && (have?.width ?? 0) < width && !this.failed.has(`${a.did}:${width}`) && !this.loading.has(a.did)) this.wanted.push({ a, pr, width });
    return have && this.sprite(a.did, have.img, have.width, px);
  }

  /** start loads for this frame's missing faces, biggest first */
  flush(): void {
    const slots = IN_FLIGHT - this.loading.size;
    if (slots > 0 && this.wanted.length) {
      this.wanted.sort((p, q) => q.pr - p.pr);
      for (const { a, width } of this.wanted.slice(0, slots)) this.load(a, width);
    }
    this.wanted = [];
  }

  private load(a: AtlasArtist, width: number): void {
    this.loading.add(a.did);
    const sources = artworkSources(a.avatar, width, 1);
    const settle = (img?: HTMLImageElement) => {
      this.loading.delete(a.did);
      if (img) this.images.set(a.did, { img, width });
      else this.failed.add(`${a.did}:${width}`);
      this.onLoad();
    };
    const attempt = (at: number) => {
      if (at >= sources.length) return settle();
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => img.naturalWidth > 0 ? settle(img) : attempt(at + 1);
      img.onerror = () => attempt(at + 1);
      img.src = sources[at];
    };
    attempt(0);
  }

  // the power-of-two size nearest the drawn size, so small faces don't shimmer
  private sprite(did: string, img: HTMLImageElement, width: number, px: number): HTMLCanvasElement {
    const size = Math.max(16, Math.min(256, 2 ** Math.ceil(Math.log2(px))));
    const key = `${did}:${width}:${size}`;
    const hit = this.sprites.get(key);
    if (hit) return hit;
    const cv = document.createElement('canvas');
    cv.width = cv.height = size;
    const g = cv.getContext('2d')!;
    g.imageSmoothingQuality = 'high';
    g.beginPath();
    g.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
    g.clip();
    // cover-fit a non-square avatar
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    g.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
    this.sprites.set(key, cv);
    return cv;
  }
}
