import { PlainError } from './plain-error.ts';
import type { Track } from './api.ts';
import { isPrivateTrack } from './track-access.ts';
import { JamConnection, type AccountJam, type JamConnectionOptions, type JamState, type JamTrack, type Pending, type PlaybackIntent } from './jam-connection.ts';
import { queueCheckpoint, type QueueCheckpoint, type QueueStorage } from './queue-checkpoint.ts';
import { mergeQueueMutations, type DurableQueueEdit, type QueueMutation } from './queue-mutation.ts';
import * as queue from './queue-state.ts';
import { recordPlayback } from './playback-diagnostics.ts';

const EDIT_INTERVAL_MS = 50;

export type Reference = JamTrack & { key: string };
export function queueReference(track: Track, key: string, from?: queue.QueueSource): Reference {
  if (isPrivateTrack(track)) throw new PlainError('private tracks stay in the private queue.');
  if (!track.record.cid) throw new PlainError('this track is unavailable');
  return { id: track.id, uri: track.record.uri, cid: track.record.cid, key, durationMs: Math.round((track.metadata.duration_seconds ?? 0) * 1000), ...(from ? { from } : {}) };
}

export interface PersonalQueueOptions {
  owner: string;
  storage: QueueStorage;
  id(): string;
  resolve(ids: string[], signal?: AbortSignal): Promise<{ data: Track[]; missing: string[] }>;
  /** The signed-in listener's own only-you copy of the track that was at this public id; undefined for anyone else's. */
  hidden?(id: string): Promise<Track | undefined>;
  changed(state: queue.QueueState<Track>, checkpoint?: QueueCheckpoint): void;
  remote(state: JamState, force: boolean): void;
  error(message: string): void;
  connected?(state: JamState): void;
  /** The jam the account is in, on this device or another. */
  jam?(jam: AccountJam | undefined): void;
  /** This device's playback client, to tell whether the coordinator gave it the output. */
  client?: string;
  connect?: Omit<JamConnectionOptions, 'onState' | 'onPhase' | 'onResult' | 'onError' | 'onClose' | 'onJam'>;
}

export class PersonalQueue {
  state: queue.QueueState<Track> = queue.emptyQueue();
  wire?: JamState;
  readonly cache = new Map<string, Track>();
  private readonly validated = new Set<string>();
  private readonly requests = new AbortController();
  private readonly missing = new Set<string>();
  /** The listener's own tracks that are only you now, by the public id their entries still hold. */
  private readonly hidden = new Map<string, Track>();
  private readonly standIns = new Map<string, Track>();
  private readonly fetching = new Set<string>();
  private connection?: JamConnection;
  private mutations: QueueMutation[] = [];
  private sent?: string;
  private lastEditSentAt = -Infinity;
  closed = false;
  private connected = false;
  private readonly waiters = new Set<(connected: boolean) => void>();
  private writes: Promise<void> = Promise.resolve();
  private pumping = false;
  /** Edits made here and not yet in `mutations`: they are being written to storage. */
  private storing: DurableQueueEdit[] = [];
  private hydrateRetry?: ReturnType<typeof setTimeout>;
  private hydrateDelay = 3_000;
  private commands = new Map<string, { finish(value: boolean): void; timer: ReturnType<typeof setTimeout> }>();
  private checkpoint?: QueueCheckpoint;
  private localVersion = 0;
  private chosen?: string; // an entry picked here that the server has yet to take: it plays here now
  initialized = false;
  private readonly options: PersonalQueueOptions;

  constructor(options: PersonalQueueOptions) { this.options = options; }

  async start(adopt?: QueueCheckpoint) {
    const version = this.localVersion;
    let restored = adopt;
    try {
      restored ??= queueCheckpoint(await this.options.storage.load(this.options.owner), this.options.owner) ?? undefined;
      this.mutations = mergeQueueMutations(await this.options.storage.loadMutations(this.options.owner), this.mutations);
    } catch { this.options.error('could not restore your saved queue'); }
    if (this.closed) return;
    if (restored && version === this.localVersion) {
      this.checkpoint = restored;
      this.state = restored.state;
      for (const entry of restored.state.entries) if (!this.cache.has(entry.track.id)) this.cache.set(entry.track.id, entry.track);
      this.options.changed(this.state, restored);
    }
    this.initialized = true;
    recordPlayback('queue session started', { synchronized: !!this.options.connect, entries: this.state.entries.length });
    if (!this.options.connect) {
      // stand-ins saved in place of a track's details have nothing else to fill them in
      void this.refill(this.state.entries.filter(entry => entry.track.metadata.title === LOADING).map(entry => entry.track.id));
      return;
    }
    const connect = this.options.connect;
    let attempts = 0;
    this.connection = new JamConnection({ ...connect,
      admit: async () => {
        attempts++;
        try {
          const admission = await connect.admit();
          recordPlayback('queue admitted', { attempt: attempts });
          return admission;
        } catch (failure) {
          recordPlayback('queue admission failed', { attempt: attempts, error: failure instanceof Error ? failure.message : String(failure) });
          throw failure;
        }
      },
      onState: (state, force) => {
        if (!state.personal || this.closed) return;
        console.info('[queue] state', { revision: state.revision, occurrence: state.occurrence, entries: state.queue.length, playing: state.playing });
        const output = state.personal.output;
        recordPlayback('queue state', { revision: state.revision, entries: state.queue.length, playing: state.playing,
          output: !output ? 'none' : output.clientId === this.options.client ? 'this device' : 'another device' });
        this.wire = state;
        this.project();
        this.options.remote(state, force);
        void this.hydrate();
      },
      onPhase: phase => {
        const previous = this.connected;
        this.connected = phase === 'connected';
        if (phase !== 'connected' || !previous) recordPlayback('queue ' + phase, { attempts });
        if (!previous && this.connected && this.wire) this.options.connected?.(this.wire);
        if (this.connected) for (const finish of this.waiters) finish(true);
        if (!this.connected) {
          this.sent = undefined;
          // the socket took their answers with it
          for (const command of this.commands.values()) { clearTimeout(command.timer); command.finish(false); }
          this.commands.clear();
        } else void this.pump();
      },
      onClose: (code, reason, opened) => recordPlayback('queue socket closed', { code, reason: reason || undefined, opened }),
      onJam: jam => { if (!this.closed) this.options.jam?.(jam); },
      onError: message => this.options.error(message.replaceAll('the jam', 'your queue').replaceAll('the Jam', 'your queue')),
      onResult: (command, outcome) => {
        console.info('[queue] result', { action: command.action, outcome });
        recordPlayback('queue result', { action: command.action, outcome });
        const waiting = this.commands.get(command.id);
        if (waiting) { clearTimeout(waiting.timer); this.commands.delete(command.id); waiting.finish(['applied', 'noop', 'duplicate'].includes(outcome)); }
        if (this.mutations[0]?.id !== command.id) return;
        this.mutations.shift();
        this.sent = undefined;
        void this.persistMutations([], [command.id]).then(() => this.pump()).catch(() => this.options.error('could not save your queue change'));
        if (!['applied', 'noop', 'duplicate'].includes(outcome)) this.options.error('your queue changed. please try that edit again.');
        this.project();
      },
    });
    await this.connection.connect();
  }

  leaveJam() { this.connection?.leaveJam(); }

  remember(tracks: Track[]) {
    if (tracks.some(isPrivateTrack)) throw new PlainError('private tracks stay in the private queue.');
    for (const track of tracks) {
      if (this.standIns.get(track.id) === track) continue; // drawn in place of a gone track, not news of it
      this.cache.set(track.id, track); this.validated.add(track.id); this.missing.delete(track.id); this.hidden.delete(track.id); this.standIns.delete(track.id);
    }
  }

  /** An artist changed their tracks or their name: the queue asks for theirs again, and shows what it had until the answer is in. */
  async reread(artist: string) {
    await this.refill(this.state.entries.filter(entry => entry.track.artist.did === artist).map(entry => entry.track.id));
  }
  private async refill(wanted: string[]) {
    const ids = [...new Set(wanted)];
    for (let at = 0; at < ids.length; at += 100) {
      const found = await this.options.resolve(ids.slice(at, at + 100), this.requests.signal).catch(() => undefined);
      if (!found || this.closed) return;
      this.remember(found.data);
      await this.lose(found.missing);
      this.project();
    }
  }
  isMissing(id: string) { return this.missing.has(id); }
  hiddenCopy(id: string) { return this.hidden.get(id); }

  /**
   * Nothing is at these public ids. The listener's own track may have become only you: its entry then shows that copy's
   * title and cover. The entry keeps the public id either way, because the account queue never holds an only-you address.
   */
  private async lose(ids: string[]) {
    const copies = await Promise.all(ids.map(id => this.options.hidden?.(id).catch(() => undefined)));
    if (this.closed) return;
    for (const [at, id] of ids.entries()) {
      const copy = copies[at];
      if (copy) this.hidden.set(id, copy); else this.hidden.delete(id);
      this.standIns.delete(id);
      this.missing.add(id); this.validated.delete(id); this.cache.delete(id);
    }
  }
  /** What became of a track that wouldn't play: it's still listed (or that couldn't be asked), it's the listener's own only-you copy, or it's gone. */
  async find(id: string): Promise<Track | 'listed' | 'gone'> {
    const found = await this.options.resolve([id], this.requests.signal).catch(() => undefined);
    if (this.closed) return 'gone';
    if (found?.data.length) { this.remember(found.data); this.project(); }
    if (!(found ? found.missing.includes(id) : this.missing.has(id))) return 'listed';
    await this.lose([id]);
    if (!this.closed) this.project();
    return this.hidden.get(id) ?? 'gone';
  }
  private standIn(ref: JamTrack): Track {
    if (!this.missing.has(ref.id)) return unavailable(ref, false);
    let track = this.standIns.get(ref.id);
    if (!track) { track = unavailable(ref, true, this.hidden.get(ref.id)); this.standIns.set(ref.id, track); }
    return track;
  }

  seed() {
    const state = this.state;
    return { queue: state.entries.map(entry => queueReference(entry.track, entry.key, entry.from)), index: Math.max(0, state.index),
      playing: false, positionMs: Math.round((this.checkpoint?.position ?? 0) * 1000),
      personal: { explicitEnd: queue.explicitEnd(state), tailKind: state.tail?.kind ?? null, label: state.tail?.label ?? null,
        repeat: this.checkpoint?.repeat ?? 'off', keepPlaying: this.checkpoint?.keepPlaying ?? true, cursor: null } };
  }

  choose(key: string) {
    this.chosen = key;
    const at = this.state.entries.findIndex(entry => entry.key === key);
    if (at < 0) return;
    this.local({ ...this.state, index: at });
  }
  takeChoice() { if (this.chosen) { this.chosen = undefined; this.project(); } }

  local(state: queue.QueueState<Track>) {
    if (this.closed) return;
    if (state.entries.some(entry => isPrivateTrack(entry.track))) throw new PlainError('private tracks stay in the private queue.');
    this.localVersion++;
    this.state = state;
    this.remember(state.entries.map(entry => entry.track));
    this.options.changed(state);
  }

  /** A setting changed here that the coordinator has yet to take, so an older state can't show the old one. */
  setting<Action extends 'setRepeat' | 'setContinuation'>(action: Action) {
    return [...this.mutations.map(mutation => mutation.intent), ...this.storing]
      .findLast((intent): intent is Extract<DurableQueueEdit, { action: Action }> => intent.action === action);
  }

  edit(intent: DurableQueueEdit) { return this.editMany([intent]); }

  async editMany(intents: DurableQueueEdit[]) {
    if (this.closed || !intents.length) return;
    if (!this.options.connect) {
      if (this.canAdd(intents)) this.applyLocal(intents);
      return;
    }
    this.storing.push(...intents);
    const stored = () => { this.storing = this.storing.filter(intent => !intents.includes(intent)); };
    const write = this.writes.catch(() => {}).then(async () => {
      if (this.closed || !this.canAdd(intents)) return;
      if (this.mutations.length + intents.length > queue.MAX_QUEUE_TRACKS) {
        this.options.error('connect before adding more queue changes');
        return;
      }
      const entries = intents.map(intent => ({ id: this.options.id(), intent }));
      await this.options.storage.saveMutations(this.options.owner, entries, []);
      if (this.closed) return;
      this.mutations.push(...entries);
      stored();
      if (this.wire) this.project(); else this.applyLocal(intents);
    });
    this.writes = write;
    try { await write; }
    catch { if (!this.closed) this.options.error('could not save your queue change'); return; }
    finally { stored(); }
    await this.pump();
  }

  private canAdd(intents: DurableQueueEdit[]) {
    const additions = intents.reduce((count, intent) => count + (intent.action === 'enqueue' ? 1 : intent.action === 'restoreEntries' ? intent.queue.length : 0), 0);
    const occupied = this.state.entries.length - Math.max(0, this.state.index);
    if (additions && additions > queue.MAX_QUEUE_TRACKS - occupied) {
      this.options.error('there is not enough room in your queue. remove tracks and try again.');
      return false;
    }
    return true;
  }

  command(intent: PlaybackIntent): boolean {
    if (!this.options.connect) return false;
    if (!this.connected) { this.options.error('your queue is reconnecting'); return true; }
    this.connection?.command(intent);
    return true;
  }

  get online() { return this.connected; }
  get synchronized() { return !!this.options.connect; }
  whenConnected(limit = 15_000): Promise<boolean> {
    if (!this.options.connect || this.connected) return Promise.resolve(true);
    if (this.closed) return Promise.resolve(false);
    return new Promise(resolve => {
      const finish = (connected: boolean) => { clearTimeout(timer); this.waiters.delete(finish); if (!connected) recordPlayback('queue connect timed out'); resolve(connected); };
      const timer = setTimeout(() => finish(false), limit);
      this.waiters.add(finish);
    });
  }

  dispatch(intent: PlaybackIntent): Promise<boolean> {
    if (!this.connected || !this.wire || !this.connection) {
      recordPlayback('queue dispatch skipped', { action: intent.action, connected: this.connected, state: !!this.wire });
      return Promise.resolve(false);
    }
    const id = this.options.id();
    const wire = this.wire;
    return new Promise(resolve => {
      recordPlayback('queue dispatch', { action: intent.action });
      // one answer at a time: a command behind slow ones keeps its turn, and a socket that stops answering ends them all
      const wait = () => { this.commands.set(id, { finish: resolve, timer: setTimeout(() => {
        if (this.connection?.holds(id)) { wait(); return; }
        this.commands.delete(id); recordPlayback('queue dispatch timed out', { action: intent.action }); resolve(false);
      }, 10_000) }); };
      wait();
      if (!this.connection!.enqueuePrepared({ ...intent, id, epoch: wire.epoch, expectedRevision: wire.revision,
        occurrence: wire.occurrence, expectedOutput: wire.personal?.output?.connectionId ?? null })) {
        clearTimeout(this.commands.get(id)?.timer); this.commands.delete(id); resolve(false);
      }
    });
  }

  position(now: number) { return this.connection?.clock.serverNow() ?? now; }

  save(position: number, repeat: QueueCheckpoint['repeat'], keepPlaying: boolean) {
    if (this.closed) return;
    const snapshot: QueueCheckpoint = { version: 1, owner: this.options.owner, updatedAt: Date.now(), state: this.hidden.size ? this.withoutHidden() : this.state,
      position: this.state.entries.length ? Math.min(86400, Math.max(0, position)) : 0, repeat, keepPlaying };
    this.checkpoint = snapshot;
    this.writes = this.writes.catch(() => {}).then(() => this.options.storage.save(this.options.owner, snapshot));
    void this.writes.catch(() => this.options.error('could not save your queue'));
    return this.writes;
  }

  /** An only-you track's title and cover stay out of the saved queue: they are read again from the private space. */
  private withoutHidden(): queue.QueueState<Track> {
    return { ...this.state, entries: this.state.entries.map(entry => this.hidden.has(entry.track.id)
      ? { ...entry, track: unavailable(queueReference(entry.track, entry.key), false) } : entry) };
  }

  /** Whether every edit made here reached the account queue within `limit`. */
  async settled(limit = 3_000): Promise<boolean> {
    for (const until = Date.now() + limit; this.mutations.length || this.storing.length; await new Promise(resolve => setTimeout(resolve, 25))) {
      if (this.closed || !this.connected || Date.now() > until) return false;
    }
    return true;
  }

  progress(position: number) {
    const key = this.state.entries[this.state.index]?.key;
    if (!key || this.closed) return;
    const progress = { key, position: Math.min(86400, Math.max(0, position)), updatedAt: Date.now() };
    try { this.options.storage.latest?.(this.options.owner, progress); } catch { /* the queued write below still runs */ }
    this.writes = this.writes.catch(() => {}).then(() => this.options.storage.progress(this.options.owner, progress));
    void this.writes.catch(() => this.options.error('could not save your playback position'));
  }

  close() {
    this.closed = true;
    clearTimeout(this.hydrateRetry);
    this.requests.abort();
    this.connection?.close();
    for (const command of this.commands.values()) { clearTimeout(command.timer); command.finish(false); }
    this.commands.clear();
    for (const finish of this.waiters) finish(false);
  }

  private persistMutations(entries: QueueMutation[], remove: string[] = []) {
    const write = this.writes.catch(() => {}).then(() => this.options.storage.saveMutations(this.options.owner, entries, remove)).then(merged => {
      const head = this.mutations[0];
      if (head && entries[0]?.id === head.id) head.base = merged.find(saved => saved.id === head.id)?.base ?? head.base;
    });
    this.writes = write;
    return write;
  }

  private async pump() {
    if (this.pumping || this.closed || !this.connected || this.sent || !this.wire || !this.mutations.length) return;
    this.pumping = true;
    try {
      // The coordinator accepts 30 messages per second, including transport commands and heartbeats.
      const wait = Math.min(EDIT_INTERVAL_MS, EDIT_INTERVAL_MS - (Date.now() - this.lastEditSentAt));
      if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
      if (this.closed || !this.connected || !this.wire || !this.mutations.length) return;
      const head = this.mutations[0];
      head.base ??= { epoch: this.wire.epoch, expectedRevision: this.wire.revision, occurrence: this.wire.occurrence,
        expectedOutput: this.wire.personal?.output?.connectionId ?? null };
      await this.persistMutations([{ ...head }]);
      if (this.closed || !this.connected || this.mutations[0] !== head) return;
      const command: Pending = { ...head.intent, id: head.id, ...head.base };
      this.sent = head.id;
      if (this.connection?.enqueuePrepared(command)) this.lastEditSentAt = Date.now();
      else this.sent = undefined;
    } catch { this.options.error('could not send your queue change'); }
    finally { this.pumping = false; }
  }

  private applyLocal(intents: DurableQueueEdit[]) {
    const next = intents.reduce((state, intent) => this.reduce(state, intent), this.state);
    if (next !== this.state) this.localVersion++;
    this.state = next;
    this.options.changed(this.state);
  }

  private reduce(state: queue.QueueState<Track>, intent: DurableQueueEdit): queue.QueueState<Track> {
    switch (intent.action) {
      case 'enqueue': { const track = this.cache.get(intent.entry.id); return track ? queue.enqueue(state, { key: intent.entry.key, track, ...(intent.entry.from ? { from: intent.entry.from } : {}) }) : state; }
      case 'removeEntry': return queue.removeEntry(state, state.entries.findIndex(entry => entry.key === intent.entryKey));
      case 'removeEntries': return queue.removeEntries(state, new Set(intent.entryKeys));
      case 'restoreEntries': return queue.restoreEntries(state, intent.queue.flatMap(ref => { const track = this.cache.get(ref.id); return track ? [{ key: ref.key, track }] : []; }), intent);
      case 'moveEntry': {
        const from = state.entries.findIndex(entry => entry.key === intent.entryKey);
        let to = intent.beforeKey ? state.entries.findIndex(entry => entry.key === intent.beforeKey) : state.entries.length;
        if (from < to) to--;
        return queue.moveEntry(state, from, to);
      }
      case 'clearPicks': return queue.clearPicks(state);
      case 'shufflePicks': {
        const picks = queue.explicitEnd(state), end = queue.chosenEnd(state);
        const inOrder = (entries: queue.QueueEntry<Track>[]) => {
          const byKey = new Map(entries.map(entry => [entry.key, entry]));
          const ordered = intent.queue.flatMap(ref => { const entry = byKey.get(ref.key); byKey.delete(ref.key); return entry ? [entry] : []; });
          return [...ordered, ...byKey.values()];
        };
        return { ...state, entries: [...state.entries.slice(0, state.index + 1), ...inOrder(state.entries.slice(state.index + 1, picks)),
          ...inOrder(state.entries.slice(picks, end)), ...state.entries.slice(end)] };
      }
      case 'setContinuation': return intent.keepPlaying ? state : queue.trimGenerated(state);
      default: return state;
    }
  }

  private project() {
    if (!this.wire?.personal) {
      if (this.options.connect) return;
      const entries = this.state.entries.map(entry => ({ entry, track: this.missing.has(entry.track.id) ? this.standIn(queueReference(entry.track, entry.key)) : this.cache.get(entry.track.id) ?? entry.track }));
      if (entries.every(({ entry, track }) => entry.track === track)) return;
      this.state = { ...this.state, entries: entries.map(({ entry, track }) => ({ ...entry, track })) };
      this.options.changed(this.state);
      return;
    }
    const wire = this.wire;
    const personal = wire.personal!;
    for (const ref of wire.queue) {
      const track = this.cache.get(ref.id);
      if (track && track.metadata.duration_seconds === null && ref.durationMs > 0) this.cache.set(ref.id, { ...track, metadata: { ...track.metadata, duration_seconds: ref.durationMs / 1000 } });
    }
    let state: queue.QueueState<Track> = { entries: wire.queue.map(ref => ({ key: ref.key!, track: this.cache.get(ref.id) ?? this.standIn(ref), ...(ref.from ? { from: ref.from } : {}) })),
      index: wire.queue.length ? wire.index : -1, ...(personal.tailKind ? { tail: { from: personal.explicitEnd, kind: personal.tailKind, label: personal.label ?? 'keep playing' } } : {}) };
    for (const mutation of this.mutations) state = this.reduce(state, mutation.intent);
    const chosen = this.chosen ? state.entries.findIndex(entry => entry.key === this.chosen) : -1;
    if (chosen >= 0) state = { ...state, index: chosen };
    const previous = this.state;
    const same = previous.index === state.index && previous.entries.length === state.entries.length
      && previous.entries.every((entry, at) => entry.key === state.entries[at].key && entry.track === state.entries[at].track && entry.from?.id === state.entries[at].from?.id)
      && previous.tail?.from === state.tail?.from && previous.tail?.kind === state.tail?.kind && previous.tail?.label === state.tail?.label;
    if (!same) { this.state = state; this.options.changed(state); }
  }

  /** Hands the state on again, without moving the sound that already plays it. */
  reapply() { if (this.wire) { this.project(); this.options.remote(this.wire, false); } }
  refresh() { if (this.wire) { this.project(); this.options.remote(this.wire, true); } }

  private async hydrate() {
    const state = this.wire;
    if (!state) return;
    const ids = [...new Set([...state.queue.slice(state.index), ...state.queue.slice(0, state.index)].map(ref => ref.id))]
      .filter(id => !this.validated.has(id) && !this.missing.has(id) && !this.fetching.has(id));
    const chunks = [ids.slice(0, 100), ids.slice(100, 200)].filter(chunk => chunk.length);
    await Promise.all(chunks.map(async ids => {
      for (const id of ids) this.fetching.add(id);
      try {
        const result = await this.options.resolve(ids, this.requests.signal);
        if (this.closed) return;
        this.hydrateDelay = 3_000;
        this.remember(result.data);
        await this.lose(result.missing);
        if (this.closed) return;
        this.project();
        if (this.wire) this.options.remote(this.wire, false);
      } catch {
        if (this.closed) return;
        this.options.error('could not load your queue');
        clearTimeout(this.hydrateRetry);
        this.hydrateRetry = setTimeout(() => { void this.hydrate(); }, this.hydrateDelay);
        this.hydrateDelay = Math.min(60_000, this.hydrateDelay * 2);
      }
      finally { for (const id of ids) this.fetching.delete(id); }
    }));
  }
}

const LOADING = 'loading…';

/** Stands in for a track whose details are still on their way, or that is gone; `copy` is where its artist can still read it. */
export function unavailable(ref: JamTrack, gone: boolean, copy?: Track): Track {
  const parts = ref.uri.slice(5).split('/');
  return { object: 'track', id: ref.id, record: { uri: ref.uri, cid: ref.cid, revision: null, collection: parts[1] ?? '', rkey: parts[2] ?? '' },
    metadata: { title: copy?.metadata.title ?? (gone ? 'unavailable track' : LOADING), description: null, album: null, duration_seconds: ref.durationMs / 1000, created_at: '' },
    artist: copy?.artist ?? { did: parts[0] ?? '', profile: { handle: '', display_name: '', avatar_url: null } }, media: copy?.media ?? {}, access: { visibility: 'public' }, metrics: { play_count: 0, like_count: 0 } };
}
