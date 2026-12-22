import { displayUrl } from '@plyr/next-core/artwork';
import { ArtistFaces } from './faces';
import { Covers } from './covers';
import { reducedMotion } from '$lib/motion';
import { flight } from '@plyr/next-core/atlas/flight';
import { neighborhoods, type Neighborhood } from '@plyr/next-core/atlas/neighborhoods';
import { NODE, nodeField, nodeSizes, spread, weights, type NodeField } from '@plyr/next-core/atlas/nodes';
import { clamp01, fadeIn, fadeOut, rgba } from '@plyr/next-core/atlas/palette';
import { fog, hueAt, oklch } from '@plyr/next-core/atlas/sky';
import { fitView, type AtlasView, type FitOptions } from '@plyr/next-core/atlas/view';
import type { AtlasArtist, AtlasCallbacks, AtlasData, AtlasOptions } from '@plyr/next-core/atlas/types';

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 26;
const HUES = 36;
/** smaller than this on screen, a tap means "take me there" rather than "play this" */
const TOO_SMALL = 7;
/** px per map unit where names hand over: regions, then the smaller groups inside them, then tracks */
const NAMES = { regionsOut: [1000, 500], groupsIn: [900, 500], groupsOut: [3600, 1600] };

interface Box { x: number; y: number; hw: number; hh: number }

export class AtlasRenderer {
  private ctx: CanvasRenderingContext2D;
  private data: AtlasData | null = null;
  private dark: boolean;
  private dpr = Math.min(3, window.devicePixelRatio || 1);
  private W = 0;
  private H = 0;
  private font = 'system-ui, sans-serif';

  private view: AtlasView = { zoom: 1, panX: 0, panY: 0 };
  private scale = 1;
  private cx = 0;
  private cy = 0;

  // nodes are the tracks, then the artists
  private tracks = 0;
  private people: AtlasArtist[] = [];
  private field: NodeField | null = null;
  private half = new Float32Array(0);
  private hue = new Uint8Array(0);
  private lift = new Map<number, number>();
  private links: Uint16Array[] = [];
  private regions: Neighborhood[] = [];
  private groups: Neighborhood[] = [];
  private names: (Box & { place: Neighborhood })[] = [];

  private glow: { cv: HTMLCanvasElement; x: number; y: number; size: number } | null = null;
  private beads: HTMLCanvasElement[] = [];
  private tiles: HTMLCanvasElement[] = [];
  private faces = new ArtistFaces(() => this.draw());
  private covers = new Covers(() => this.draw(), url => displayUrl(url, 128, 2));

  private focus = -1;
  private opened = 0;
  private frame = 0;
  private last = 0;
  private destroyed = false;
  private touched = false;
  private overlays: FitOptions = {};
  private observer: ResizeObserver;
  private off: (() => void)[] = [];

  /** where wheel and buttons are heading; the view glides after it, holding the point under the cursor */
  private aim: { zoom: number; x: number; y: number } | null = null;
  private trip: { path: ReturnType<typeof flight>; start: number; ms: number } | null = null;
  private drift = { x: 0, y: 0 };

  constructor(private canvas: HTMLCanvasElement, private cb: AtlasCallbacks, private options: AtlasOptions) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas 2d context unavailable');
    this.ctx = ctx;
    this.dark = options.dark;
    this.observer = new ResizeObserver(() => this.resize());
    if (canvas.parentElement) this.observer.observe(canvas.parentElement);
    if (!options.preview) this.bindInput();
    this.resize();
  }

  setData(data: AtlasData): void {
    const { points, artists } = data;
    this.data = data;
    this.tracks = points.length;
    const { x, y } = spread(points.map(p => p.x), points.map(p => p.y));
    const loud = weights(points);
    const most = Math.max(1, ...artists.map(a => a.count));
    // a face for everyone with a few tracks here; a single track is already its own cover
    const people = artists.filter(a => a.count >= 5);
    this.people = people;
    this.field = nodeField([
      ...points.map((_, i) => ({ x: x[i], y: y[i], weight: loud[i], round: false })),
      ...people.map(a => ({ x: a.cx, y: a.cy, weight: Math.sqrt(a.count / most), round: true }))
    ]);
    this.half = new Float32Array(this.tracks + people.length);
    this.hue = Uint8Array.from(x, (_, i) => Math.round((hueAt(x[i], y[i]) / 360) * HUES) % HUES);
    const core = points.map(p => p.core);
    this.regions = neighborhoods(data.clusters.coarse, x, y, points.map(p => p.clusterCoarse), core, this.hue);
    this.groups = neighborhoods(data.clusters.fine, x, y, points.map(p => p.clusterFine), core, this.hue);
    this.links = nearest(x, y, 5);
    this.font = getComputedStyle(this.canvas).fontFamily || this.font;
    if (data.sheet) void this.covers.load(data.sheet).catch(() => {});
    this.opened = reducedMotion() || this.options.preview ? -1e6 : performance.now();
    this.paintTheme();
    this.fitToData();
    this.draw();
  }

  destroy(): void {
    this.destroyed = true;
    cancelAnimationFrame(this.frame);
    this.observer.disconnect();
    for (const off of this.off) off();
  }

  /** Tells the map what floats over it, so tracks and labels keep clear. */
  setOverlays(overlays: FitOptions): void {
    this.overlays = overlays;
    if (!this.touched) this.fitToData();
    this.draw();
  }

  setDark(dark: boolean): void {
    if (this.dark === dark) return;
    this.dark = dark;
    this.paintTheme();
    this.draw();
  }

  // --- moving around ---

  /** Brings every track into view, far-off islands included. */
  showWhole(): void {
    if (!this.field || !this.W) return;
    this.fly(this.fitted({ ...this.overlays, whole: true }));
  }

  zoomBy(factor: number): void {
    this.zoomAt(factor, this.W / 2, this.H / 2);
  }

  panBy(dx: number, dy: number): void {
    this.hold();
    this.move(dx, dy);
    this.draw();
  }

  private zoomAt(factor: number, x: number, y: number): void {
    const from = this.aim?.zoom ?? this.view.zoom;
    this.hold();
    const zoom = clampZoom(from * factor);
    if (reducedMotion()) this.zoomTo(zoom, x, y);
    else this.aim = { zoom, x, y };
    this.draw();
  }

  /** the person is moving the map: it stops framing itself, and any glide ends where it is */
  private hold(): void {
    if (!this.touched) this.cb.onMove?.();
    this.touched = true;
    this.trip = this.aim = null;
    this.drift = { x: 0, y: 0 };
  }

  private fly(to: AtlasView): void {
    this.hold();
    if (reducedMotion()) this.view = to;
    else {
      const path = flight(this.view, to);
      this.trip = { path, start: performance.now(), ms: Math.min(1100, Math.max(280, path.length * 380)) };
    }
    this.draw();
  }

  /** takes the middle of the screen to a place on the map */
  private flyTo(x: number, y: number, zoom: number): void {
    this.fly({ zoom: clampZoom(zoom), panX: -x, panY: -y });
  }

  private zoomTo(zoom: number, x: number, y: number): void {
    this.measure();
    const [mx, my] = this.toMap(x, y);
    this.view = { ...this.view, zoom };
    this.measure();
    this.view = { zoom, panX: (x - this.W / 2) / this.scale - mx, panY: (y - this.H / 2) / this.scale - my };
  }

  private move(dx: number, dy: number): void {
    this.measure();
    this.view = { ...this.view, panX: this.view.panX + dx / this.scale, panY: this.view.panY + dy / this.scale };
  }

  private fitted(options: FitOptions): AtlasView {
    const { x, y } = this.field!;
    return fitView(x.subarray(0, this.tracks), y.subarray(0, this.tracks), this.W, this.H, options);
  }

  private fitToData(): void {
    if (this.field && this.W && this.H) this.view = this.fitted(this.overlays);
  }

  private measure(): void {
    this.scale = Math.min(this.W, this.H) * 0.42 * this.view.zoom;
    this.cx = this.W / 2 + this.view.panX * this.scale;
    this.cy = this.H / 2 + this.view.panY * this.scale;
  }

  private toMap(sx: number, sy: number): [number, number] {
    return [(sx - this.cx) / this.scale, (sy - this.cy) / this.scale];
  }

  private resize(): void {
    const rect = this.canvas.parentElement?.getBoundingClientRect();
    this.W = rect?.width ?? window.innerWidth;
    this.H = rect?.height ?? window.innerHeight;
    this.canvas.width = Math.round(this.W * this.dpr);
    this.canvas.height = Math.round(this.H * this.dpr);
    this.canvas.style.width = `${this.W}px`;
    this.canvas.style.height = `${this.H}px`;
    if (!this.touched) this.fitToData();
    this.draw();
  }

  // --- frames ---

  private draw(): void {
    if (!this.frame && !this.destroyed) this.frame = requestAnimationFrame(now => this.step(now));
  }

  private step(now: number): void {
    this.frame = 0;
    if (this.destroyed || !this.field) return;
    const dt = Math.min(0.05, (now - this.last) / 1000 || 0.016);
    this.last = now;
    let busy = false;
    if (this.trip) {
      const t = clamp01((now - this.trip.start) / this.trip.ms);
      this.view = this.trip.path.at(t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);
      if (t >= 1) this.trip = null;
      busy = true;
    }
    if (this.aim) {
      const { zoom, x, y } = this.aim;
      const left = Math.log(zoom / this.view.zoom);
      const done = Math.abs(left) < 0.002;
      this.zoomTo(done ? zoom : this.view.zoom * Math.exp(left * (1 - Math.exp(-dt * 16))), x, y);
      if (done) this.aim = null;
      busy = true;
    }
    if (Math.hypot(this.drift.x, this.drift.y) > 12) {
      this.move(this.drift.x * dt, this.drift.y * dt);
      const slow = Math.exp(-dt * 4.2);
      this.drift = { x: this.drift.x * slow, y: this.drift.y * slow };
      busy = true;
    }
    if (this.focus >= 0 && !this.lift.has(this.focus)) this.lift.set(this.focus, 0);
    for (const [i, at] of this.lift) {
      const to = i === this.focus ? 1 : 0;
      const next = reducedMotion() ? to : at + (to - at) * (1 - Math.exp(-dt * 18));
      if (Math.abs(next - to) < 0.01) {
        if (to) this.lift.set(i, 1);
        else this.lift.delete(i);
      } else {
        this.lift.set(i, next);
        busy = true;
      }
    }
    if (now - this.opened < 1100) busy = true;
    this.render(now);
    if (busy) this.draw();
  }

  private render(now: number): void {
    const { ctx, W, H, field, data, tracks, half, dpr } = this;
    if (!field || !data) return;
    this.measure();
    const { scale, cx, cy } = this;
    const small = W < 600;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = this.dark ? '#0a0a0a' : '#fafafa';
    ctx.fillRect(0, 0, W, H);

    if (this.glow) {
      const { cv, x, y, size } = this.glow;
      ctx.imageSmoothingEnabled = true;
      ctx.globalAlpha = (this.dark ? 0.44 : 0.62) * (1 - 0.7 * clamp01((scale - 800) / 2600));
      ctx.drawImage(cv, cx + x * scale, cy + y * scale, size * scale, size * scale);
    }

    nodeSizes(field, scale, half);
    if (this.focus >= 0) this.drawLinks();

    const solid: Box[] = [];
    const open = (now - this.opened) / 1100;
    ctx.imageSmoothingQuality = 'medium';
    // quietest first, so a lifted or louder cover is always on top
    for (let k = field.order.length - 1; k >= 0; k--) {
      const i = field.order[k];
      if (this.lift.has(i)) continue;
      this.drawNode(i, open, k / field.order.length, solid);
    }
    for (const i of this.lift.keys()) this.drawNode(i, open, 0, solid);
    ctx.globalAlpha = 1;
    this.faces.flush();
    if (this.options.preview) return;

    // --- words: one pass, biggest places first, and nothing lands on anything else ---
    const taken: Box[] = (this.overlays.keepOut ?? []).map(o => ({ x: o.x + o.w / 2, y: o.y + o.h / 2, hw: o.w / 2, hh: o.h / 2 }));
    const free = (box: Box, over: Box[]) => !over.some(o => Math.abs(o.x - box.x) < o.hw + box.hw && Math.abs(o.y - box.y) < o.hh + box.hh);
    const shown = clamp01(open * 2 - 0.8);
    this.names = [];
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    const write = (text: string, x: number, y: number, ink: string, halo: number) => {
      ctx.strokeStyle = this.dark ? `rgba(10,10,10,${halo})` : `rgba(250,250,250,${halo})`;
      ctx.lineWidth = 3.5;
      ctx.strokeText(text, x, y);
      ctx.fillStyle = ink;
      ctx.fillText(text, x, y);
    };
    const bright = this.dark ? '#fff' : '#111';
    const place = (list: Neighborhood[], alpha: number, max: number, sizes: [number, number], weight: number) => {
      if (alpha < 0.02) return;
      let count = 0;
      const seen = new Set<string>();
      for (const n of list) {
        if (count >= max) break;
        if (seen.has(n.label)) continue;
        const size = sizes[0] + (sizes[1] - sizes[0]) * Math.sqrt(n.count / list[0].count);
        ctx.font = `${weight} ${size}px ${this.font}`;
        const hw = ctx.measureText(n.label).width / 2 + 6;
        const x = cx + n.x * scale;
        if (x - hw < 8 || x + hw > W - 8) continue;
        const hh = size / 2 + 4;
        for (const y of [cy + n.top * scale - size, cy + n.bottom * scale + size, cy + n.y * scale]) {
          const box = { x, y, hw, hh };
          if (y < hh + 6 || y > H - hh - 6 - (this.overlays.bottom ?? 0) || !free(box, taken) || !free({ ...box, hw: hw - 8, hh: hh - 6 }, solid)) continue;
          taken.push(box);
          this.names.push({ ...box, place: n });
          ctx.globalAlpha = alpha * shown;
          const hue = (n.step / HUES) * 360;
          write(n.label, x, y, rgba(this.dark ? oklch(0.95, 0.035, hue) : oklch(0.3, 0.07, hue), 1), 0.75);
          seen.add(n.label);
          count++;
          break;
        }
      }
    };
    place(this.regions, fadeOut(scale, NAMES.regionsOut[0], NAMES.regionsOut[1]), small ? 6 : 12, small ? [11.5, 15] : [13, 19], 650);
    place(this.groups, fadeIn(scale, NAMES.groupsIn[0], NAMES.groupsIn[1]) * fadeOut(scale, NAMES.groupsOut[0], NAMES.groupsOut[1]), small ? 6 : 14, small ? [11, 13] : [12, 15], 650);

    ctx.textBaseline = 'alphabetic';
    if (scale > 1000) {
      for (const i of field.order) {
        const h = half[i];
        if (i >= tracks || h < 18) continue;
        const title = clamp01((h - 18) / 5);
        const x = cx + field.x[i] * scale;
        const y = cy + field.y[i] * scale;
        if (x < -h || x > W + h || y < -h || y > H + h) continue;
        const room = 2 * h + 14;
        const p = data.points[i];
        const both = h > 34;
        const box = { x, y: y + h + (both ? 17 : 10), hw: room / 2 - 2, hh: both ? 14 : 7 };
        if (!free(box, taken) || !free({ ...box, hw: box.hw - 8, hh: box.hh - 3 }, solid.filter(o => o.y > y + 1))) continue;
        taken.push(box);
        ctx.globalAlpha = title;
        ctx.font = `600 ${small ? 10.5 : 11.5}px ${this.font}`;
        write(this.fitText(p.title, room), x, y + h + 14, bright, 0.7);
        if (both) {
          ctx.globalAlpha = title * 0.62;
          ctx.font = `500 ${small ? 10 : 10.5}px ${this.font}`;
          write(this.fitText(p.artist, room), x, y + h + 27, bright, 0.7);
        }
      }
    }
    ctx.globalAlpha = 1;
  }

  private drawNode(i: number, open: number, rank: number, solid: Box[]): void {
    const { ctx, field, half, tracks, dpr } = this;
    const lift = this.lift.get(i) ?? 0;
    let h = half[i];
    if (h <= 0 && !lift) return;
    const x = this.cx + field!.x[i] * this.scale;
    const y = this.cy + field!.y[i] * this.scale;
    // louder tracks arrive first, the rest fill in around them
    const t = clamp01(open * 2.2 - rank * 1.1);
    if (t <= 0) return;
    const arrive = t < 1 ? 1 + 2.2 * (t - 1) ** 3 + 1.2 * (t - 1) ** 2 : 1;
    h = Math.max(0, h * arrive);
    if (lift) h += lift * Math.max(Math.min(6, h * 0.16), 11 - h);
    if (x + h < 0 || x - h > this.W || y + h < 0 || y - h > this.H) return;
    ctx.globalAlpha = Math.min(1, t * 1.5);
    if (i >= tracks) {
      const a = this.people[i - tracks];
      const face = this.faces.face(a, h, h * 2 * dpr);
      if (face) ctx.drawImage(face, x - h, y - h, h * 2, h * 2);
      else {
        ctx.drawImage(this.beads[Math.round((hueAt(field!.x[i], field!.y[i]) / 360) * HUES) % HUES], x - h, y - h, h * 2, h * 2);
        ctx.font = `600 ${Math.round(h * 0.95)}px ${this.font}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = this.dark ? '#0a0a0a' : '#fff';
        ctx.fillText((a.name || a.handle || '?').charAt(0).toLowerCase(), x, y + h * 0.05);
      }
      solid.push({ x, y, hw: h, hh: h });
      return;
    }
    const tile = clamp01((h - NODE.bead) / (NODE.tile - NODE.bead));
    if (tile < 1) {
      const r = h * (1.12 - 0.35 * tile);
      ctx.globalAlpha *= 0.86;
      ctx.drawImage(this.beads[this.hue[i]], x - r, y - r, r * 2, r * 2);
    }
    if (tile > 0) {
      ctx.globalAlpha = Math.min(1, t * 1.5) * tile;
      const art = this.covers.picture(this.data!.points[i].thumb, h * 2 * dpr);
      if (art) ctx.drawImage(art.cv, art.x, art.y, art.size, art.size, x - h, y - h, h * 2, h * 2);
      else ctx.drawImage(this.tiles[this.hue[i]], x - h, y - h, h * 2, h * 2);
      if (lift > 0.02) {
        ctx.globalAlpha = lift;
        ctx.strokeStyle = this.dark ? '#fff' : '#111';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(x - h - 1.5, y - h - 1.5, h * 2 + 3, h * 2 + 3, h * 0.4 + 1);
        ctx.stroke();
      }
      if (h > 8) solid.push({ x, y, hw: h, hh: h });
    }
  }

  /** what a track sounds closest to, only while it's the one being looked at */
  private drawLinks(): void {
    const { ctx, field, focus } = this;
    if (focus >= this.tracks) return;
    const x = this.cx + field!.x[focus] * this.scale;
    const y = this.cy + field!.y[focus] * this.scale;
    ctx.lineWidth = 1.25;
    ctx.globalAlpha = 0.55 * (this.lift.get(focus) ?? 0);
    ctx.strokeStyle = rgba(this.color(this.hue[focus]), 1);
    ctx.beginPath();
    for (const j of this.links[focus]) {
      ctx.moveTo(x, y);
      ctx.lineTo(this.cx + field!.x[j] * this.scale, this.cy + field!.y[j] * this.scale);
    }
    ctx.stroke();
  }

  private lengths = new Map<string, string>();
  private fitText(text: string, room: number): string {
    const key = `${this.ctx.font}|${Math.round(room / 4)}|${text}`;
    let fitted = this.lengths.get(key);
    if (fitted === undefined) {
      fitted = text;
      while (fitted.length > 1 && this.ctx.measureText(fitted === text ? text : fitted + '…').width > room) fitted = fitted.slice(0, -1).trimEnd();
      if (fitted !== text) fitted += '…';
      if (this.lengths.size > 4000) this.lengths.clear();
      this.lengths.set(key, fitted);
    }
    return fitted;
  }

  private color(step: number): [number, number, number] {
    return this.dark ? oklch(0.74, 0.11, (step / HUES) * 360) : oklch(0.6, 0.15, (step / HUES) * 360);
  }

  private paintTheme(): void {
    if (!this.field) return;
    const make = (px: number, paint: (g: CanvasRenderingContext2D) => void) => {
      const cv = document.createElement('canvas');
      cv.width = cv.height = px;
      paint(cv.getContext('2d')!);
      return cv;
    };
    const steps = Array.from({ length: HUES }, (_, k) => k);
    this.beads = steps.map(k => make(32, g => {
      const c = this.color(k);
      const light = g.createRadialGradient(12, 11, 0, 16, 16, 15);
      light.addColorStop(0, rgba(this.dark ? oklch(0.88, 0.07, (k / HUES) * 360) : c, 1));
      light.addColorStop(1, rgba(c, 1));
      g.fillStyle = light;
      g.beginPath();
      g.arc(16, 16, 15, 0, Math.PI * 2);
      g.fill();
    }));
    // a track with no cover: a tile in the colour of its place
    this.tiles = steps.map(k => make(128, g => {
      const hue = (k / HUES) * 360;
      const fill = g.createLinearGradient(0, 0, 128, 128);
      fill.addColorStop(0, rgba(this.dark ? oklch(0.55, 0.12, hue + 14) : oklch(0.84, 0.09, hue + 14), 1));
      fill.addColorStop(1, rgba(this.dark ? oklch(0.33, 0.09, hue - 14) : oklch(0.72, 0.12, hue - 14), 1));
      g.fillStyle = fill;
      g.beginPath();
      g.roundRect(1, 1, 126, 126, 25);
      g.fill();
      // the same note the rest of the app shows for a track without art
      g.strokeStyle = g.fillStyle = this.dark ? 'rgba(255,255,255,0.5)' : 'rgba(0,0,0,0.4)';
      g.lineWidth = 6;
      g.lineCap = g.lineJoin = 'round';
      g.beginPath();
      g.moveTo(54, 82); g.lineTo(54, 46); g.lineTo(84, 40); g.lineTo(84, 76);
      g.stroke();
      g.beginPath();
      g.arc(46, 82, 8, 0, 7);
      g.arc(76, 76, 8, 0, 7);
      g.fill();
    }));
    const { x, y, size, pixels, rgba: light } = fog(this.field.x.subarray(0, this.tracks), this.field.y.subarray(0, this.tracks), this.dark);
    this.glow = { x, y, size, cv: make(pixels, g => g.putImageData(new ImageData(light, pixels, pixels), 0, 0)) };
  }

  // --- input ---

  /** the node under a point: the one drawn there, or the closest within reach */
  private hit(sx: number, sy: number, reach: number): number {
    if (!this.field) return -1;
    let best = -1;
    let score = Infinity;
    for (let i = 0; i < this.half.length; i++) {
      const h = this.half[i];
      if (h <= 0) continue;
      const d = Math.max(Math.abs(this.cx + this.field.x[i] * this.scale - sx), Math.abs(this.cy + this.field.y[i] * this.scale - sy)) - h;
      if (d < score && d < reach) {
        score = d;
        best = i;
      }
    }
    return best;
  }

  private look(i: number, x: number, y: number): void {
    if (i === this.focus) return;
    this.focus = i;
    if (i >= this.tracks) {
      this.cb.onHover(null, 0, 0);
      this.cb.onHoverArtist(this.people[i - this.tracks], x, y);
    } else {
      this.cb.onHoverArtist(null, 0, 0);
      this.cb.onHover(i >= 0 ? this.data!.points[i] : null, x, y);
    }
    this.draw();
  }

  private choose(x: number, y: number, touch: boolean): void {
    const name = this.names.find(n => Math.abs(n.x - x) < n.hw + (touch ? 6 : 0) && Math.abs(n.y - y) < n.hh + (touch ? 10 : 0));
    const i = this.hit(x, y, touch ? 14 : 6);
    if (name && !(i >= 0 && this.half[i] >= TOO_SMALL && this.hit(x, y, 0) === i)) {
      this.look(-1, 0, 0);
      const n = name.place;
      const room = Math.min(this.W, this.H - (this.overlays.bottom ?? 0)) * 0.42;
      const base = Math.min(this.W, this.H) * 0.42;
      this.flyTo(n.x, n.y, Math.max(this.view.zoom * 1.6, room / (Math.max(0.05, n.r * 1.7) * base)));
      return;
    }
    if (i >= this.tracks) return this.cb.onActivateArtist(this.people[i - this.tracks]);
    if (i >= 0 && this.half[i] >= TOO_SMALL) {
      if (!touch || this.focus === i) this.cb.onActivate(this.data!.points[i]);
      else this.look(i, x, y);
      return;
    }
    this.look(-1, 0, 0);
    // too small to make out: go and see it
    if (i >= 0) this.flyTo(this.field!.x[i], this.field!.y[i], Math.max(this.view.zoom * 2.4, 1600 / (Math.min(this.W, this.H) * 0.42)));
  }

  private bindInput(): void {
    const { canvas } = this;
    const on = <K extends keyof HTMLElementEventMap>(type: K, run: (e: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions) => {
      canvas.addEventListener(type, run, options);
      this.off.push(() => canvas.removeEventListener(type, run, options));
    };
    const at = (e: MouseEvent): [number, number] => {
      const rect = canvas.getBoundingClientRect();
      return [e.clientX - rect.left, e.clientY - rect.top];
    };
    const down = new Map<number, { x: number; y: number }>();
    let start = { x: 0, y: 0 };
    let moved = false;
    let speed = { x: 0, y: 0, at: 0 };
    let tapped = { at: 0, x: 0, y: 0 };

    on('wheel', e => {
      e.preventDefault();
      const px = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
      // a trackpad pinch arrives as tiny ctrl+wheel steps, so each one has to count for more
      const factor = Math.exp(-px * (e.ctrlKey ? 0.018 : 0.006));
      this.look(-1, 0, 0);
      this.zoomAt(Math.min(3, Math.max(1 / 3, factor)), ...at(e));
    }, { passive: false });

    on('pointerdown', e => {
      if (e.button !== 0) return;
      canvas.setPointerCapture(e.pointerId);
      const [x, y] = at(e);
      if (e.isPrimary) down.clear();
      down.set(e.pointerId, { x, y });
      if (down.size === 1) {
        start = { x, y };
        moved = false;
        speed = { x: 0, y: 0, at: performance.now() };
      } else moved = true;
      if (this.trip || this.aim || this.drift.x || this.drift.y) this.hold();
    });

    on('pointermove', e => {
      const [x, y] = at(e);
      const was = down.get(e.pointerId);
      if (!was) {
        if (e.pointerType !== 'mouse') return;
        this.measure();
        const i = this.hit(x, y, 6);
        this.look(i, x, y);
        canvas.style.cursor = i >= 0 || this.names.some(n => Math.abs(n.x - x) < n.hw && Math.abs(n.y - y) < n.hh) ? 'pointer' : 'grab';
        return;
      }
      if (!moved && Math.hypot(x - start.x, y - start.y) < (e.pointerType === 'mouse' ? 4 : 9)) return;
      if (!moved) this.look(-1, 0, 0);
      moved = true;
      this.hold();
      if (down.size >= 2) {
        const [a, b] = [...down.values()];
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const gap = Math.hypot(a.x - b.x, a.y - b.y);
        down.set(e.pointerId, { x, y });
        const [c, d] = [...down.values()];
        this.zoomTo(clampZoom(this.view.zoom * (Math.hypot(c.x - d.x, c.y - d.y) / Math.max(1, gap))), mid.x, mid.y);
        this.move((c.x + d.x) / 2 - mid.x, (c.y + d.y) / 2 - mid.y);
        speed = { x: 0, y: 0, at: 0 };
      } else {
        const now = performance.now();
        const dt = Math.max(4, now - speed.at) / 1000;
        const keep = Math.exp(-dt * 30);
        speed = { x: speed.x * keep + ((x - was.x) / dt) * (1 - keep), y: speed.y * keep + ((y - was.y) / dt) * (1 - keep), at: now };
        this.move(x - was.x, y - was.y);
        down.set(e.pointerId, { x, y });
      }
      this.draw();
    });

    const up = (e: PointerEvent) => {
      if (!down.delete(e.pointerId) || down.size) return;
      const now = performance.now();
      if (moved) {
        if (speed.at && now - speed.at < 60 && !reducedMotion()) this.drift = { x: speed.x, y: speed.y };
        this.draw();
        return;
      }
      if (e.type !== 'pointerup') return;
      const [x, y] = at(e);
      this.measure();
      const twice = now - tapped.at < 320 && Math.hypot(x - tapped.x, y - tapped.y) < 24;
      tapped = { at: twice ? 0 : now, x, y };
      if (twice && this.hit(x, y, 0) < 0) this.zoomAt(2.6, x, y);
      else this.choose(x, y, e.pointerType !== 'mouse');
    };
    on('pointerup', up);
    on('pointercancel', up);
    // a finger lifting also counts as leaving, and must not drop what it just picked
    on('pointerleave', e => { if (e.pointerType === 'mouse' && !down.size) this.look(-1, 0, 0); });
  }
}

function clampZoom(zoom: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
}

function nearest(xs: Float32Array, ys: Float32Array, count: number): Uint16Array[] {
  return Array.from(xs, (x, i) => {
    const d = Array.from(xs, (other, j) => ({ j, d: (other - x) ** 2 + (ys[j] - ys[i]) ** 2 }));
    return Uint16Array.from(d.sort((a, b) => a.d - b.d).slice(1, count + 1), n => n.j);
  });
}
