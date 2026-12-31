import { sayFailure } from './plain-error.ts';
import type { Listen } from './listening-session.ts';
import type { DurableQueueEdit } from './queue-mutation.ts';
import { isQueueSource, type QueueSource } from './queue-state.ts';
import { canonicalId } from './record-ids.ts';
export interface JamTrack {
  id: string;
  uri: string;
  cid: string;
  durationMs: number;
  key?: string;
  /** On an account's own queue: what it was queued with. Older coordinators never say. */
  from?: QueueSource;
}

export interface PersonalQueueState {
  explicitEnd: number;
  tailKind: 'collection' | 'generated' | null;
  label: string | null;
  repeat: 'off' | 'all' | 'one';
  keepPlaying: boolean;
  cursor: string | null;
  output: { clientId: string; connectionId: string } | null;
  disconnected: boolean;
  /** Every open client of the account (tabs, the app), named for the "play on" list. Older coordinators send none. */
  devices?: PersonalDevice[];
  /** The play in progress, for the next device to go on with. */
  listen?: Listen | null;
}

export interface PersonalDevice { clientId: string; connectionId: string; label: string }

export interface JamState {
  epoch: string;
  revision: number;
  queue: JamTrack[];
  index: number;
  occurrence: number;
  playing: boolean;
  positionMs: number;
  updatedAtMs: number;
  /** Which version of the jam's records everyone in it writes, fixed when it starts. None in a jam from before records. */
  recordsVersion?: number | null;
  personal?: PersonalQueueState | null;
}

export type JamIntent =
  | { action: 'play' | 'pause' }
  | { action: 'seek'; positionMs: number }
  | { action: 'replaceQueue'; queue: JamTrack[]; index: number; playing?: boolean }
  | { action: 'selectTrack'; index: number; playing?: boolean };
export type JamQueueEdit = (queue: JamTrack[], index: number) => { queue: JamTrack[]; index: number; playing?: boolean };

export type PersonalQueueIntent = DurableQueueEdit
  | { action: 'playContext'; queue: (JamTrack & { key: string })[]; index: number; label?: string; playing: boolean; positionMs?: number }
  | { action: 'selectTrack'; entryKey: string; playing?: boolean; moveOutput?: false }
  | { action: 'advance'; moveOutput?: false }
  // moveOutput false: act on the device already playing instead of bringing the sound here
  | { action: 'play' | 'pause'; moveOutput: false }
  | { action: 'transfer'; target?: string; playing?: boolean }
  | { action: 'appendContinuation'; queue: (JamTrack & { key: string })[]; cursor?: string | null }
  | { action: 'progress'; positionMs: number; entry?: JamTrack; listen?: Listen };

export type PlaybackIntent = JamIntent | PersonalQueueIntent;
export type Pending = PlaybackIntent & { id: string; epoch: string; expectedRevision: number; occurrence: number; expectedOutput?: string | null };
/** `people` are DIDs, and names the first 50 of `count`. `away` are those of them whose app isn't connected right now, like a phone that's asleep. */
export interface JamPeople { people: string[]; count: number; away?: string[]; look?: JamLook }
/** The jam is over for good: its host left it, or started another, whose key `moved` is. */
export class JamEnded extends Error {
  readonly moved: string | undefined;
  constructor(moved: unknown) { super('this jam has ended.'); this.moved = typeof moved === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(moved) ? moved : undefined; }
}
/** The jam an account is in, on whichever of its devices, and who is there. */
export interface AccountJam extends JamPeople { host: string; key: string }
/** How many have their app connected, so could be hearing it now. */
export const listening = (here: JamPeople) => here.count - (here.away?.length ?? 0);
/** How a jam's page draws its people. The host picks for everyone. */
export type JamLook = 'faces' | 'marbles';
export type JamPhase = 'connecting' | 'connected' | 'reconnecting' | 'closed';
export interface JamSocket {
  readyState: number;
  onopen: WebSocket['onopen'];
  onmessage: WebSocket['onmessage'];
  onclose: WebSocket['onclose'];
  onerror: WebSocket['onerror'];
  send(value: string): void;
  close(code?: number): void;
}

/** Closing with this says "back in a moment". Closing without a code is leaving. */
const COMING_BACK = 4000;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

const names = (value: unknown): value is string[] => Array.isArray(value) && value.every(did => typeof did === 'string');

export function isPersonalQueue(value: unknown, length: number): value is PersonalQueueState {
  if (!record(value) || !Number.isSafeInteger(value.explicitEnd) || typeof value.explicitEnd !== 'number' || value.explicitEnd < 0 || value.explicitEnd > length
    || (value.repeat !== 'off' && value.repeat !== 'all' && value.repeat !== 'one') || typeof value.keepPlaying !== 'boolean' || typeof value.disconnected !== 'boolean') return false;
  if (value.tailKind !== null && value.tailKind !== 'collection' && value.tailKind !== 'generated') return false;
  if (value.label !== null && (typeof value.label !== 'string' || value.label.length > 200)) return false;
  if (value.cursor !== null && (typeof value.cursor !== 'string' || value.cursor.length > 4096)) return false;
  if (value.output !== null && (!record(value.output) || typeof value.output.clientId !== 'string' || typeof value.output.connectionId !== 'string'
    || !/^[a-zA-Z0-9_-]{1,64}$/.test(value.output.clientId) || !/^[a-zA-Z0-9_-]{1,64}$/.test(value.output.connectionId))) return false;
  if (value.devices !== undefined && (!Array.isArray(value.devices) || value.devices.length > 8 || !value.devices.every(device => record(device)
    && typeof device.clientId === 'string' && typeof device.connectionId === 'string' && typeof device.label === 'string' && device.label.length <= 40))) return false;
  return value.tailKind !== null || value.explicitEnd === length;
}

export function isJamState(value: unknown): value is JamState {
  if (!record(value) || typeof value.epoch !== 'string' || typeof value.occurrence !== 'number'
      || typeof value.playing !== 'boolean' || !Array.isArray(value.queue) || value.queue.length > 200) return false;
  if (![value.revision, value.index, value.occurrence, value.positionMs, value.updatedAtMs].every(n => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)) return false;
  if ((value.index as number) >= Math.max(1, value.queue.length)) return false;
  if (!value.queue.length && (value.index !== 0 || value.playing || value.positionMs !== 0)) return false;
  const personal = value.personal !== undefined && value.personal !== null;
  if (personal && !isPersonalQueue(value.personal, value.queue.length)) return false;
  const keys = new Set<string>();
  return value.queue.every(track => record(track) && typeof track.id === 'string' && typeof track.uri === 'string'
    && typeof track.cid === 'string' && typeof track.durationMs === 'number' && Number.isSafeInteger(track.durationMs) && track.durationMs >= (personal ? 0 : 1) && track.durationMs <= 86_400_000 && (track.from === undefined || track.from === null || isQueueSource(track.from)) && (!personal ||
      typeof track.key === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(track.key) && !keys.has(track.key) && !!keys.add(track.key)));
}

export function jamPosition(state: JamState, serverNowMs: number): number {
  const elapsed = state.playing ? Math.max(0, serverNowMs - state.updatedAtMs) : 0;
  const duration = state.queue[state.index]?.durationMs ?? 0;
  const position = state.positionMs + elapsed;
  if (state.personal?.repeat === 'one' && state.playing && duration > 0) return position % duration;
  return Math.max(0, Math.min(duration || (state.personal ? 86_400_000 : Number.MAX_SAFE_INTEGER), position));
}

/**
 * What time it is for the server. Everything it stamps was stamped before it got here, and an answer after it was asked for,
 * so each message says how far apart the two clocks can be. When those stop agreeing, this device's clock stood still or
 * skipped, as in a phone or laptop that slept, and only what came after counts.
 */
export class JamClock {
  private least = -Infinity;
  private most = Infinity;
  private readonly now: () => number;
  constructor(now: () => number) { this.now = now; }
  observe(serverTimeMs: number, sentAt?: number) {
    if (!Number.isFinite(serverTimeMs)) return;
    const least = serverTimeMs - this.now(), most = sentAt === undefined ? Infinity : serverTimeMs - sentAt;
    const agree = Math.max(least, this.least) <= Math.min(most, this.most);
    this.least = agree ? Math.max(least, this.least) : least;
    this.most = agree ? Math.min(most, this.most) : most;
  }
  /** Known closely enough to keep sound together. */
  sure = () => this.most - this.least <= 200;
  /** News rarely takes longer than a tenth of a second to get here; a slow answer to a question says little. */
  serverNow = () => this.now() + (this.least === -Infinity ? 0 : this.least + Math.min(100, (this.most - this.least) / 2));
}

export interface JamConnectionOptions {
  admit: () => Promise<{ ticket: string; websocketUrl: string }>;
  socket?: (url: string) => JamSocket;
  now?: () => number;
  onState: (state: JamState, force: boolean) => void;
  onPhase: (phase: JamPhase) => void;
  /** Everyone in the jam, in the order they came in. Older coordinators never say. */
  onPeople?: (people: JamPeople) => void;
  /** On an account's own connection: the jam it is in, on this device or another. Older coordinators never say. */
  onJam?: (jam: AccountJam | undefined) => void;
  /** The jam is over and this connection with it; `moved` is the jam its host started instead. Older coordinators never say. */
  onEnded?: (moved: string | undefined) => void;
  /** The socket's close code and reason, and whether it opened first; for diagnostics. */
  onClose?: (code: number, reason: string, opened: boolean) => void;
  onError: (message: string) => void;
  onResult?: (intent: Pending, outcome: string) => void;
}

export class JamConnection {
  state: JamState | undefined;
  readonly clock: JamClock;
  private socket: JamSocket | undefined;
  /** Gives up on the socket now. Its own close can take seconds to be announced, and nothing sent meanwhile arrives. */
  private drop: ((reason: string) => void) | undefined;
  private closed = false;
  private awaitingSnapshot = true;
  /** Where this device last told the queue its sound was. */
  private reported: number | undefined;
  private generation = 0;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private snapshotTimer: ReturnType<typeof setTimeout> | undefined;
  private commandTimer: ReturnType<typeof setTimeout> | undefined;
  private inFlight: Pending | undefined;
  private pending: Pending[] = [];
  private readonly queueEdits = new WeakMap<Pending, { apply: JamQueueEdit; original?: JamTrack[] }>();
  private serial = 0;
  private lastMessageAt = 0;
  private readonly readTime: () => number;
  private pings = new Map<string, number>();
  /** Quick questions in a row, for when an answer came too late to tell the time by. */
  private asked = 0;
  private readonly options: JamConnectionOptions;
  constructor(options: JamConnectionOptions) {
    this.options = options;
    const wall = Date.now();
    const monotonic = performance.now();
    this.readTime = options.now ?? (() => wall + performance.now() - monotonic);
    this.clock = new JamClock(this.readTime);
  }

  async connect() {
    if (this.closed) return;
    const generation = ++this.generation;
    this.awaitingSnapshot = true;
    this.options.onPhase(this.state ? 'reconnecting' : 'connecting');
    try {
      const admission = await this.options.admit();
      if (this.closed || generation !== this.generation) return;
      const socket = this.options.socket?.(admission.websocketUrl) ?? new WebSocket(admission.websocketUrl);
      this.socket = socket;
      let first = true;
      let opened = false;
      let over = false;
      const lost = (code: number, reason: string) => {
        if (over || generation !== this.generation) return;
        over = true;
        this.options.onClose?.(code, reason, opened);
        this.clearSocket();
        if (this.closed) return;
        this.options.onPhase(this.state ? 'reconnecting' : 'connecting');
        const delay = Math.min(10_000, 250 * 2 ** this.reconnectAttempt++) * (0.5 + Math.random() * 0.5);
        this.reconnectTimer = setTimeout(() => void this.connect(), delay);
      };
      this.drop = reason => { socket.close(COMING_BACK); lost(0, reason); };
      socket.onopen = () => {
        opened = true;
        if (this.closed || generation !== this.generation) { if (this.closed) socket.close(); else socket.close(COMING_BACK); return; }
        this.lastMessageAt = this.now();
        this.snapshotTimer = setTimeout(() => this.drop?.('no state'), 8_000);
        this.ping();
        this.heartbeat = setInterval(() => {
          if (this.now() - this.lastMessageAt > 30_000) this.drop?.('silent');
          else { this.asked = 0; this.ping(); }
        }, 10_000);
      };
      socket.onmessage = event => {
        if (this.closed || generation !== this.generation || socket.readyState !== 1 || typeof event.data !== 'string') return;
        this.lastMessageAt = this.now();
        try {
          const message: unknown = JSON.parse(event.data);
          if (!record(message)) return;
          if (message.type === 'pong' && typeof message.id === 'string' && typeof message.serverTimeMs === 'number') {
            const sent = this.pings.get(message.id);
            if (sent !== undefined) { this.clock.observe(message.serverTimeMs, sent); this.pings.delete(message.id); this.askTime(); }
            return;
          }
          if (message.type === 'people') {
            const { people, count, look, away } = message;
            if (names(people) && Number.isSafeInteger(count)) this.options.onPeople?.({ people, count: count as number, ...(names(away) ? { away } : {}), ...(look === 'faces' || look === 'marbles' ? { look } : {}) });
            return;
          }
          if (message.type === 'ended') { this.end(new JamEnded(message.moved)); return; }
          if (message.type === 'jam') {
            const { jam } = message;
            if (jam === null) this.options.onJam?.(undefined);
            else if (record(jam) && typeof jam.host === 'string' && typeof jam.key === 'string' && names(jam.people) && Number.isSafeInteger(jam.count))
              this.options.onJam?.({ host: jam.host, key: jam.key, people: jam.people, count: jam.count as number, ...(names(jam.away) ? { away: jam.away } : {}) });
            return;
          }
          if (typeof message.serverTimeMs === 'number') { this.clock.observe(message.serverTimeMs); this.askTime(); }
          if (isJamState(message.state)) {
            // a queue saved before short track ids still names tracks by the long form
            const next = { ...message.state, queue: message.state.queue.map(track => ({ ...track, id: canonicalId(track.id) })) };
            const previous = this.state;
            if (!first && previous && next.epoch !== previous.epoch) { this.drop?.('new epoch'); return; }
            if (first || !previous || next.revision >= previous.revision) {
              // this device's own report coming back is older than its sound by the trip there and back: never a place to go to
              // so is a jam that went on by itself while the connection was away
              const force = first && (!previous || !!next.personal) || previous?.epoch !== next.epoch || previous?.occurrence !== next.occurrence
                || next.positionMs !== this.reported && Math.abs(next.positionMs - (previous ? jamPosition(previous, next.updatedAtMs) : next.positionMs)) > 50;
              this.state = next;
              if (first || !previous || previous.epoch !== next.epoch || previous.revision !== next.revision) this.options.onState(next, force);
              first = false;
              this.awaitingSnapshot = false;
              clearTimeout(this.snapshotTimer);
              this.reconnectAttempt = 0;
              this.options.onPhase('connected');
            }
          }
          if (message.type === 'result' && message.id === this.inFlight?.id) {
            const sent = this.inFlight;
            const revision = this.state?.revision;
            if (!this.state?.personal && message.outcome === 'applied' && sent && revision === sent.expectedRevision + 1) {
              for (const pending of this.pending) if (pending.epoch === sent.epoch && pending.occurrence === sent.occurrence && pending.expectedRevision === sent.expectedRevision) pending.expectedRevision = revision;
            } else if (message.outcome !== 'applied' && message.outcome !== 'noop' && message.outcome !== 'duplicate'
              // someone else asked for the same song first
              && !(message.outcome === 'conflict' && sent?.action === 'selectTrack' && 'index' in sent && this.state?.index === sent.index)) {
              this.options.onError(message.outcome === 'forbidden' ? 'only the host can seek in this jam' : 'the jam changed. try that action again.');
            }
            if (sent) this.options.onResult?.(sent, String(message.outcome));
            this.inFlight = undefined;
            clearTimeout(this.commandTimer);
            this.flush();
          }
        } catch { this.options.onError('could not read the jam update'); }
      };
      socket.onerror = () => socket.close(COMING_BACK);
      socket.onclose = event => lost(event?.code ?? 0, event?.reason ?? '');
    } catch (failure) {
      if (this.closed || generation !== this.generation) return;
      if (failure instanceof JamEnded) { this.end(failure); return; }
      this.options.onError(sayFailure(failure, 'could not connect to the jam. retrying…'));
      this.reconnectAttempt++;
      this.reconnectTimer = setTimeout(() => void this.connect(), Math.min(10_000, 500 * this.reconnectAttempt));
    }
  }

  command(intent: PlaybackIntent, expected?: Pick<JamState, 'epoch' | 'revision' | 'occurrence'>): boolean {
    return this.submit(intent, expected);
  }

  /** Only the host's pick counts; everyone hears it with who is here. */
  pickLook(look: JamLook) {
    if (this.closed || this.socket?.readyState !== 1) return false;
    this.socket.send(JSON.stringify({ type: 'look', look }));
    return true;
  }

  /** On an account's own connection: takes the account out of the jam it left without saying so. */
  leaveJam() {
    if (!this.closed && this.socket?.readyState === 1) this.socket.send(JSON.stringify({ type: 'leave' }));
  }

  editQueue(edit: JamQueueEdit): boolean {
    return this.queueEdit(edit, true);
  }

  /** An edit that holds whatever else changed in the queue meanwhile: it's worked out on the queue as it is when it goes out. */
  mergeQueue(edit: JamQueueEdit): boolean {
    return this.queueEdit(edit, false);
  }

  appendQueue(tracks: JamTrack[]): boolean {
    return this.mergeQueue((queue, index) => ({ queue: [...queue, ...tracks], index }));
  }

  insertNext(tracks: JamTrack[]): boolean {
    return this.mergeQueue((queue, index) => ({ queue: [...queue.slice(0, index + 1), ...tracks, ...queue.slice(index + 1)], index }));
  }

  private queueEdit(apply: JamQueueEdit, requireSameQueue: boolean): boolean {
    const state = this.state;
    if (!state || state.personal) { this.options.onError('waiting for the jam to connect'); return false; }
    return this.submit({ action: 'replaceQueue', queue: state.queue, index: state.index }, state,
      { apply, original: requireSameQueue ? state.queue : undefined });
  }

  private submit(intent: PlaybackIntent, expected?: Pick<JamState, 'epoch' | 'revision' | 'occurrence'>,
    edit?: { apply: JamQueueEdit; original?: JamTrack[] }): boolean {
    if (!this.takes()) { this.options.onError('the jam is reconnecting'); return false; }
    const state = this.state!;
    const base = expected ?? state;
    const command = { ...intent, id: `${Math.floor(this.now()).toString(36)}-${++this.serial}-${Math.random().toString(36).slice(2, 10)}`, epoch: base.epoch,
      expectedRevision: base.revision, occurrence: base.occurrence, ...(state.personal ? { expectedOutput: state.personal.output?.connectionId ?? null } : {}) };
    if (edit) this.queueEdits.set(command, edit);
    return this.enqueuePrepared(command);
  }

  /** Whether a command can go out now. A socket on its way to closed is given up here, so whoever asks hears it is offline. */
  takes() {
    if (this.awaitingSnapshot || !this.state || this.closed) return false;
    if (this.socket?.readyState === 1) return true;
    this.drop?.('closing');
    return false;
  }

  enqueuePrepared(command: Pending): boolean {
    if (!this.takes()) return false;
    if (command.action === 'seek') this.pending = this.pending.filter(pending => pending.action !== 'seek');
    if (this.pending.length >= 16) { this.options.onError('waiting for the jam to catch up'); return false; }
    this.pending.push(command);
    this.flush();
    return true;
  }

  /** A command still on its way: sent and not answered, or waiting its turn behind one that is. */
  holds(id: string) { return this.inFlight?.id === id || this.pending.some(command => command.id === id); }

  close() {
    this.closed = true;
    this.generation++;
    clearTimeout(this.reconnectTimer);
    this.clearSocket();
    this.socket?.close();
    this.socket = undefined;
    this.options.onPhase('closed');
  }

  private end({ moved }: JamEnded) {
    this.close();
    this.options.onEnded?.(moved);
  }

  private now() { return this.readTime(); }
  private askTime() { if (!this.clock.sure() && !this.pings.size && this.asked < 4) { this.asked++; this.ping(); } }
  private ping() {
    const id = `clock-${++this.serial}`;
    const clientTimeMs = this.now();
    this.pings.set(id, clientTimeMs);
    if (this.pings.size > 8) this.pings.delete(this.pings.keys().next().value!);
    this.socket?.send(JSON.stringify({ type: 'ping', id, clientTimeMs }));
  }
  private flush() {
    if (this.awaitingSnapshot || this.inFlight || !this.pending.length || this.socket?.readyState !== 1) return;
    const next = this.pending.shift()!;
    if (!this.state?.personal && (next.epoch !== this.state?.epoch || next.occurrence !== this.state?.occurrence)) { this.flush(); return; }
    const duplicateIntent = next.expectedRevision < this.state!.revision && (next.action === 'play' && this.state!.playing || next.action === 'pause' && !this.state!.playing);
    if (!this.state?.personal && next.expectedRevision !== this.state?.revision && !duplicateIntent) { this.pending = []; this.options.onError('the jam changed. try that action again.'); return; }
    const edit = this.queueEdits.get(next);
    if (edit && this.state && next.action === 'replaceQueue') {
      const { queue, index } = this.state;
      if (edit.original && (edit.original.length !== queue.length || edit.original.some((track, at) => {
        const latest = queue[at];
        return track.id !== latest.id || track.uri !== latest.uri || track.cid !== latest.cid || track.key !== latest.key;
      }))) {
        this.options.onError('the jam queue changed. try that action again.');
        this.flush();
        return;
      }
      Object.assign(next, edit.apply(queue.slice(), index));
    }
    this.inFlight = next;
    if (next.action === 'progress') this.reported = next.positionMs;
    this.socket.send(JSON.stringify(next));
    this.commandTimer = setTimeout(() => this.drop?.('no answer'), 8_000);
  }
  private clearSocket() {
    clearInterval(this.heartbeat);
    clearTimeout(this.snapshotTimer);
    clearTimeout(this.commandTimer);
    this.awaitingSnapshot = true;
    this.pings.clear();
    this.asked = 0;
    this.pending = [];
    this.inFlight = undefined;
  }
}
