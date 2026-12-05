import { ClipOp, createPicture, matchFont, PaintStyle, Skia, StrokeJoin, TileMode, type SkCanvas, type SkFont, type SkImage, type SkPaint, type SkPicture } from '@shopify/react-native-skia';
import { faceTint, hueColors, inkOf, lighten, rgba, type HueColors } from '@plyr/next-core/atlas/palette';
import type { Glow, PreparedAtlas, Scene } from './scene';

const GLOW_STOPS = [0, 0.2, 0.4, 0.6, 0.8, 1];
const FLOOR = Math.exp(-3);

/** a glow's gaussian falloff, drifting core -> mid -> edge as it fades, as on the web */
function glowStops(c: HueColors) {
  return GLOW_STOPS.map(t => {
    const [from, to, f] = t < 0.5 ? [c.core, c.mid, t * 2] : [c.mid, c.edge, (t - 0.5) * 2];
    const rgb = [0, 1, 2].map(k => Math.round(from[k] + (to[k] - from[k]) * f)) as HueColors['core'];
    return Skia.Color(rgba(rgb, (Math.exp(-3 * t * t) - FLOOR) / (1 - FLOOR)));
  });
}

/** bsky serves a small avatar rendition beside the full one */
const smallAvatar = (url: string) => url.replace('/img/avatar/plain/', '/img/avatar_thumbnail/plain/');

/**
 * Faces and covers, decoded once and kept for the life of the screen. A few load at a time, biggest
 * first as the scene asks for them; `onLoad` fires when a batch lands so the map can be recorded again.
 */
export class AtlasImages {
  private images = new Map<string, SkImage | 'loading' | 'failed'>();
  private queue: string[] = [];
  private inFlight = 0;
  private landed = 0;
  private alive = true;
  constructor(private onLoad: () => void) {}

  get(url: string): SkImage | undefined {
    const got = this.images.get(url);
    if (got === undefined) {
      this.images.set(url, 'loading');
      this.queue.push(url);
      this.pump();
    }
    return typeof got === 'object' ? got : undefined;
  }

  failed(url: string) { return this.images.get(url) === 'failed'; }

  dispose() {
    this.alive = false;
    this.queue = [];
  }

  private pump() {
    while (this.alive && this.inFlight < 6 && this.queue.length) {
      const url = this.queue.shift()!;
      this.inFlight++;
      Skia.Data.fromURI(url)
        .then(data => Skia.Image.MakeImageFromEncoded(data))
        .catch(() => null)
        .then(image => {
          this.inFlight--;
          if (!this.alive) return;
          this.images.set(url, image ?? 'failed');
          this.landed++;
          this.pump();
          // one redraw per handful of images, and one for the last of a batch
          if (this.landed % 6 === 0 || this.inFlight === 0) this.onLoad();
        });
    }
  }
}

export interface Look { dark: boolean; background: string; accent: string; fontFamily?: string }

const fonts = new Map<string, SkFont>();
function fontFor(family: string | undefined, size: number, weight: '500' | '600' | '700'): SkFont {
  const key = `${family}|${size}|${weight}`;
  let font = fonts.get(key);
  if (!font) fonts.set(key, (font = matchFont({ ...(family ? { fontFamily: family } : {}), fontSize: size, fontWeight: weight })));
  return font;
}

function paint(color: string, opacity = 1, style = PaintStyle.Fill, width = 0): SkPaint {
  const p = Skia.Paint();
  p.setAntiAlias(true);
  p.setColor(Skia.Color(color));
  p.setAlphaf(opacity);
  p.setStyle(style);
  if (style === PaintStyle.Stroke) p.setStrokeWidth(width);
  return p;
}

/**
 * The map for one scene, recorded once in screen pixels. The UI thread replays it under the live
 * camera every frame, so recording (on the JS thread) never holds up a pinch or a pan.
 */
export function recordScene(atlas: PreparedAtlas, scene: Scene, look: Look, images: AtlasImages): SkPicture {
  const { width: W, height: H, dark, overscan } = scene.frame;
  const hues = new Map<number, HueColors>();
  const hue = (step: number) => {
    let c = hues.get(step);
    if (!c) hues.set(step, (c = hueColors(step, dark)));
    return c;
  };
  const stops = new Map<number, ReturnType<typeof glowStops>>();
  const glowLayer = (canvas: SkCanvas, glows: Glow[], alpha: number) => {
    if (!glows.length) return;
    // one layer per kind, so overlapping glows never stack past the layer's alpha
    const layer = Skia.Paint();
    layer.setAlphaf(alpha);
    canvas.saveLayer(layer);
    const p = Skia.Paint();
    p.setAntiAlias(true);
    for (const g of glows) {
      let colors = stops.get(g.step);
      if (!colors) stops.set(g.step, (colors = glowStops(hue(g.step))));
      p.setShader(Skia.Shader.MakeRadialGradient({ x: g.x, y: g.y }, g.r, colors, GLOW_STOPS, TileMode.Clamp));
      p.setAlphaf(g.opacity);
      canvas.drawCircle(g.x, g.y, g.r, p);
    }
    canvas.restore();
  };

  return createPicture(canvas => {
    glowLayer(canvas, scene.regionGlows, scene.regionAlpha);
    glowLayer(canvas, scene.clusterGlows, scene.clusterAlpha);

    for (const l of scene.links) {
      const path = Skia.Path.MakeFromSVGString(l.d);
      if (path) canvas.drawPath(path, paint(rgba(hue(l.step).mid, 1), scene.linkAlpha, PaintStyle.Stroke, scene.linkWidth));
    }

    for (const dot of scene.dots) {
      const layers = dark
        ? [{ p: paint(rgba(hue(dot.step).core, 1), 0.28), r: scene.haloWidth / 2 }, { p: paint(rgba(lighten(hue(dot.step).core, 0.42), 1), 0.9), r: scene.dotWidth / 2 }]
        : [{ p: paint(rgba(inkOf(hue(dot.step)), 1), 0.8), r: scene.dotWidth / 2 }];
      for (const { p, r } of layers) for (let k = 0; k < dot.xy.length; k += 2) canvas.drawCircle(dot.xy[k], dot.xy[k + 1], r, p);
    }

    const coverPaint = paint('#000', scene.coverAlpha);
    for (const c of scene.covers) {
      const image = images.get(atlas.data.points[c.i].thumb);
      if (!image) continue;
      const rect = Skia.XYWHRect(c.x - c.size / 2, c.y - c.size / 2, c.size, c.size);
      canvas.save();
      canvas.clipRRect(Skia.RRectXY(rect, Math.max(2, c.size * 0.08), Math.max(2, c.size * 0.08)), ClipOp.Intersect, true);
      canvas.drawImageRect(image, Skia.XYWHRect(0, 0, image.width(), image.height()), rect, coverPaint);
      canvas.restore();
    }

    const imagePaint = paint('#000');
    for (const f of scene.faces) {
      const artist = atlas.data.artists[f.i];
      const url = artist.avatar ? smallAvatar(artist.avatar) : '';
      const image = url ? images.get(url) : undefined;
      if (image) {
        const rect = Skia.XYWHRect(f.x - f.r, f.y - f.r, 2 * f.r, 2 * f.r);
        canvas.save();
        canvas.clipRRect(Skia.RRectXY(rect, f.r, f.r), ClipOp.Intersect, true);
        canvas.drawImageRect(image, Skia.XYWHRect(0, 0, image.width(), image.height()), rect, imagePaint);
        canvas.restore();
        continue;
      }
      // a tinted disk with their initial while the face loads, or when they have none
      const [red, green, blue] = faceTint(artist.did, dark);
      canvas.drawCircle(f.x, f.y, f.r, paint(`rgb(${red},${green},${blue})`));
      if (f.r >= 8) {
        const letter = (artist.name || artist.handle || '?').charAt(0).toLowerCase();
        const font = fontFor(look.fontFamily, Math.round(f.r * 0.9), '600');
        const w = font.getTextWidth(letter);
        canvas.drawText(letter, f.x - w / 2, f.y + font.getSize() * 0.35, paint(dark ? 'rgba(255,255,255,0.85)' : 'rgba(0,0,0,0.7)'), font);
      }
    }

    if (scene.selection) canvas.drawCircle(scene.selection.x, scene.selection.y, 10, paint(look.accent, 1, PaintStyle.Stroke, 3));

    const halo = paint(look.background, 0.85, PaintStyle.Stroke, 4);
    halo.setStrokeJoin(StrokeJoin.Round);
    const ink = paint(dark ? '#f2f2f2' : '#171717');
    for (const l of scene.labels) {
      const font = fontFor(look.fontFamily, l.size, l.weight);
      const x = l.x - font.getTextWidth(l.text) / 2;
      const y = l.y + l.size * 0.35;
      halo.setAlphaf(0.85 * l.alpha);
      ink.setAlphaf(l.alpha);
      canvas.drawText(l.text, x, y, halo, font);
      canvas.drawText(l.text, x, y, ink, font);
    }
  }, Skia.XYWHRect(-W * overscan, -H * overscan, W * (1 + 2 * overscan), H * (1 + 2 * overscan)));
}
