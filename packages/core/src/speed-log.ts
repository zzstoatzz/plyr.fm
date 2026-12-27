/**
 * The speed log: says where the time went when a song starts slowly or the app stops answering. Off unless a person
 * turns it on in settings. While it's off nothing here runs. Each client feeds it the same steps under the same
 * names, so a slow start on a phone and one in a browser read the same way:
 *
 *   press → load → availability → source attached → media ready → started
 */
import { playbackTrail, unnamed, type DiagnosticEvent } from './playback-diagnostics.ts';
import { ApiError, type PlaybackProblemReport } from './api.ts';
import { uriFromId } from './record-ids.ts';

export const SPEED_LOG = {
  label: 'speed log',
  detail: 'when a song starts slowly or plyr.fm freezes, tell us how long each step took. sends the song and the screen you were on, never your account.',
} as const;

/** A start slower than this is sent; quicker ones are only remembered, to compare with. */
export const SLOW_START_MS = 1_000;
const NEW_PRESS_MS = 50;
const WINDOW_MS = 5_000;
/** One stretch this long, or this much of any five seconds, reads as frozen to a person tapping. */
const STUCK_MS = 700;
const BUSY_MS = 2_000;
const SETTLE_MS = 1_500;
const LONGEST_FREEZE_MS = 15_000;
const LAUNCH_MS = 5_000;
/** A frame slower than this is one a person can see; clients pass each on to `gap`. */
export const SLOW_FRAME_MS = 50;
const ERROR_LIMIT = 240;
const TRAIL_LIMIT = 1_500;

export interface SpeedReport {
  stage: 'startup' | 'stall';
  /** absent when nothing was playing, or when the track is one only its artist can play */
  uri: string | null;
  onlyYou: boolean;
  host: string | null;
  media: string | null;
  error: string;
  trail: string;
}

export interface SpeedLogPort {
  /** the screen on show, as a route pattern: no handles, no record ids */
  screen(): string;
  playing(): boolean;
  /** what the app is holding on to, such as screens open and memory */
  holding(): string;
  events(): readonly DiagnosticEvent[];
  /** how long small answers take right now, so a slow network can be told from a slow start */
  network(host: string | null): Promise<string>;
  send(report: SpeedReport): void;
  now?(): number;
  later?(run: () => void, ms: number): void;
}

interface Start {
  by: string; from: number;
  track?: string; loads: number;
  load?: number; found?: number; attached?: number; ready?: number;
  host?: string; media?: string;
}
interface Block { at: number; ms: number }

const text = (value: unknown) => typeof value === 'string' ? value : undefined;
const stamp = (at: number) => `${new Date(at).toISOString().slice(0, 19)}Z`;

/** How much of `from`..`to` the blocks cover, counting overlapping ones once. */
export function covered(blocks: readonly Block[], from: number, to: number): number {
  let total = 0, reached = from;
  for (const { at, ms } of [...blocks].sort((a, b) => a.at - b.at)) {
    const begins = Math.max(at, reached), ends = Math.min(at + ms, to);
    if (ends > begins) { total += ends - begins; reached = ends; }
  }
  return Math.round(total);
}

export class SpeedLog {
  private readonly port: SpeedLogPort;
  private readonly now: () => number;
  private readonly later: (run: () => void, ms: number) => void;
  private readonly launched: number;
  private start: Start | undefined;
  private readonly quick: { track?: string; by: string; ms: number }[] = [];
  private current: { track?: string; host?: string; media?: string } = {};
  /** stretches when the app's code was too busy to answer, and when its frames came late */
  private busy: Block[] = [];
  private still: Block[] = [];
  private taps: Block[] = [];
  private freeze: number | undefined;

  constructor(port: SpeedLogPort) {
    this.port = port;
    this.now = port.now ?? Date.now;
    this.later = port.later ?? ((run, ms) => { setTimeout(run, ms); });
    this.launched = this.now();
  }

  /** Every playback event passes through here (`watchPlayback`). */
  event({ at, event, fields }: DiagnosticEvent) {
    if (event === 'press') { this.press(String(fields.by), at); return; }
    if (event === 'load') {
      // a song nobody pressed for (the queue moving on, a restored queue) is timed until it could play
      const pressed = this.start && (this.start.by !== 'itself' || this.start.track === fields.track);
      const start = this.start = pressed && this.start || { by: 'itself', from: at, loads: 0 };
      start.loads++;
      start.load = at;
      start.found = start.attached = start.ready = undefined;
      start.track = text(fields.track);
      this.current = { track: text(fields.track) };
      return;
    }
    const start = this.start;
    if (!start) return;
    if (event === 'started') { if (start.load !== undefined || start.by === 'resume') this.finish(at); return; }
    // a loaded song that was paused makes sound again
    if (event === 'resumed') { if (start.load === undefined && start.by === 'resume') this.finish(at); return; }
    if (event === 'load failed' || event === 'failure shown') { this.finish(at, 'an error'); return; }
    if (start.load === undefined) return;
    if (event === 'availability') {
      start.found = at;
      this.current.host = start.host = text(fields.host);
      this.current.media = start.media = text(fields.media);
    } else if (event === 'source attached') {
      start.attached = at;
      start.host ??= text(fields.host);
    } else if (event === 'media ready') {
      start.ready = at;
      if (start.by === 'itself') this.finish(at);
    }
  }

  private press(by: string, at: number) {
    // one tap can pass through two of the player's functions
    if (this.start && this.start.by !== 'itself' && at - this.start.from < NEW_PRESS_MS) return;
    this.finish(at, by);
    if (by !== 'pause') this.start = { by, from: at, loads: 0 };
  }

  /** `ended` says what cut the wait short; without it the song was heard. */
  private finish(at: number, ended?: string) {
    const start = this.start;
    this.start = undefined;
    if (!start) return;
    const ms = at - start.from;
    // a press that loaded nothing may have only rewound the song, or steered another device
    if (ended && (start.by === 'itself' || start.load === undefined && (this.port.playing() || ms > 30_000))) return;
    if (ms < SLOW_START_MS) {
      if (!ended) { this.quick.push({ track: start.track, by: start.by, ms }); if (this.quick.length > 6) this.quick.shift(); }
      return;
    }
    const earlier = this.quick.map(quick => `${quick.ms}ms ${quick.by}${quick.track && quick.track === start.track ? ' (same song)' : ''}`).join(', ');
    // the device reports what kept it busy a moment after the fact
    const events = this.port.events().slice();
    void this.port.network(start.host ?? null).catch(() => 'no answer').then(network => this.later(() => this.send('startup', start,
      describeStart(start, at, ended, covered(this.busy, start.from, at)),
      [`just after: ${network}`, earlier && `quicker starts before: ${earlier}`], events, at), 300));
  }

  /** The app's code ran this long without a break. */
  block(at: number, ms: number) { this.busy.push({ at, ms }); this.look(); }
  /** One frame took this long. Many slow ones are a crawl, one very slow one a freeze. */
  gap(at: number, ms: number) { this.still.push({ at, ms }); this.look(); }
  /** This long from a finger to the screen answering it. */
  tap(at: number, ms: number) { this.taps.push({ at, ms }); this.look(); }

  private forget() {
    const since = this.now() - LONGEST_FREEZE_MS - WINDOW_MS - SETTLE_MS;
    const recent = (list: Block[]) => list[0] && list[0].at + list[0].ms < since ? list.filter(block => block.at + block.ms >= since) : list;
    this.busy = recent(this.busy); this.still = recent(this.still); this.taps = recent(this.taps);
  }

  private look() {
    this.forget();
    const now = this.now(), recent = (block: Block) => block.at + block.ms > now - WINDOW_MS;
    if (this.freeze !== undefined || now - this.launched < LAUNCH_MS) return;
    const stuck = [...this.busy, ...this.still, ...this.taps].filter(block => recent(block) && block.ms >= STUCK_MS);
    if (!stuck.length && covered(this.busy, now - WINDOW_MS, now) < BUSY_MS && covered(this.still, now - WINDOW_MS, now) < BUSY_MS) return;
    // a freeze begins where it stuck, not at a slightly late frame before it
    const begin = Math.min(...(stuck.length ? stuck : [...this.busy, ...this.still].filter(recent)).map(block => block.at));
    this.freeze = Math.max(begin, now - LONGEST_FREEZE_MS);
    this.settle();
  }

  /** One freeze is one report: wait until the app has been quiet for a moment, but not forever. */
  private settle() {
    this.later(() => {
      const from = this.freeze;
      if (from === undefined) return;
      const now = this.now(), last = Math.max(from, ...[...this.busy, ...this.still, ...this.taps].map(block => block.at + block.ms));
      if (now - last < SETTLE_MS && now - from < LONGEST_FREEZE_MS) { this.settle(); return; }
      this.freeze = undefined;
      const { times, detail } = this.describeFreeze(from, last);
      this.busy = this.busy.filter(block => block.at > last); this.still = []; this.taps = [];
      this.send('stall', this.current, `freeze ${Math.round(last - from)}ms ${times} at=${stamp(from)}`, detail, this.port.events(), last);
    }, SETTLE_MS);
  }

  private describeFreeze(from: number, to: number) {
    const within = (blocks: readonly Block[]) => blocks.filter(block => block.at + block.ms > from);
    const longest = (blocks: readonly Block[]) => Math.round(Math.max(0, ...within(blocks).map(block => block.ms)));
    return {
      times: `app_busy=${covered(this.busy, from, to)}ms longest=${longest(this.busy)}ms slow_frames=${covered(this.still, from, to)}ms slowest_frame=${longest(this.still)}ms slowest_tap=${longest(this.taps)}ms on=${this.port.screen()} playing=${this.port.playing()}`,
      detail: [
        this.port.holding(),
        `busy: ${within(this.busy).slice(-12).map(block => `${((block.at - from) / 1000).toFixed(1)}s+${Math.round(block.ms)}ms`).join(' ') || 'nothing over 50ms'}`,
      ],
    };
  }

  /** What to say if the app never comes back from what it's doing now: kept on the device until the next launch. */
  lastWords(): SpeedReport {
    const now = this.now();
    const { times, detail } = this.describeFreeze(now - WINDOW_MS, now);
    return this.report('stall', this.current, `closed or crashed while on screen, last answered at=${stamp(now)} ${times}`, detail, this.port.events(), now);
  }

  private send(...parts: Parameters<SpeedLog['report']>) { this.port.send(this.report(...parts)); }

  private report(stage: SpeedReport['stage'], about: { track?: string; host?: string; media?: string }, error: string,
    detail: readonly (string | false | 0 | undefined)[], events: readonly DiagnosticEvent[], at: number): SpeedReport {
    const onlyYou = about.track === 'private';
    const head = detail.filter(Boolean).join(' | ').slice(0, 800);
    // an only-you song can sit further back in a public song's trail, so no trail names hosts
    return {
      stage, onlyYou, uri: about.track && !onlyYou ? uriFromId(about.track) : null,
      host: onlyYou ? null : about.host ?? null, media: about.media ?? null, error: error.slice(0, ERROR_LIMIT),
      trail: [head, playbackTrail(unnamed(events), at, TRAIL_LIMIT - head.length)].filter(Boolean).join(' | '),
    };
  }
}

function describeStart(start: Start, at: number, ended: string | undefined, busy: number) {
  const marks: [string, number | undefined][] = [['before_load', start.load], ['lookup', start.found], ['attach', start.attached], ['audio', start.ready], ['sound', at]];
  let from = start.from;
  const steps = marks.flatMap(([name, mark]) => {
    if (mark === undefined) return [];
    const step = `${name}=${mark - from}ms`;
    from = mark;
    return [step];
  });
  // cut short, the last stretch belongs to the step it was still waiting on
  if (ended) steps.push(steps.pop()!.replace('sound', `waiting_on_${marks.find(([, mark]) => mark === undefined)?.[0].replace('before_', '') ?? 'sound'}`));
  return [ended ? `no sound after ${at - start.from}ms` : `slow start ${at - start.from}ms`, `by=${start.by}`, ...steps, `app_busy=${busy}ms`,
    start.loads > 1 && `loads=${start.loads}`, ended && `ended_by=${ended.replaceAll(' ', '_')}`, `at=${stamp(start.from)}`].filter(Boolean).join(' ');
}

/** Times one small answer from each host. */
export async function timeHosts(hosts: Record<string, string | null>, get: (url: string, signal: AbortSignal) => Promise<unknown>): Promise<string> {
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 5_000);
  const times = await Promise.all(Object.entries(hosts).filter(([, host]) => host).map(async ([name, host]) => {
    const from = Date.now();
    return `${name} ${await get(`https://${host}/`, controller.signal).then(() => `${Date.now() - from}ms`, () => `failed after ${Date.now() - from}ms`)}`;
  }));
  clearTimeout(timer);
  return times.join(', ');
}

/** Sends one report to the appview's logs. A report it refuses is let go: it would be refused again. */
export async function sendSpeedReport(report: SpeedReport, device: Pick<PlaybackProblemReport, 'platform' | 'version' | 'build'>,
  send: (uri: string | null, problem: PlaybackProblemReport) => Promise<unknown>) {
  const { uri, ...problem } = report;
  try { await send(uri, { ...problem, ...device }); }
  catch (error) { if (!(error instanceof ApiError) || error.status === 429 || error.status >= 500) throw error; }
}

const KEPT = 30;

/** Reports wait on the device until they arrive: the network that made a song slow also loses the report about it. `send` rejects only when trying again could help. */
export function createSpeedOutbox<T>(store: { read(): string | null; write(value: string): void }, send: (report: T) => Promise<unknown>) {
  let sending = false;
  const kept = (): T[] => { try { return JSON.parse(store.read() ?? '[]') as T[]; } catch { return []; } };
  async function flush() {
    if (sending) return;
    sending = true;
    try {
      for (let next = kept()[0]; next !== undefined; next = kept()[0]) {
        await send(next);
        store.write(JSON.stringify(kept().slice(1)));
      }
    } catch { /* it stays for the next try */ } finally { sending = false; }
  }
  return {
    flush,
    add(report: T) { store.write(JSON.stringify([...kept().slice(sending ? 0 : -(KEPT - 1)), report])); void flush(); },
  };
}
