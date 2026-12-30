import { createPersonalPlayback, type PersonalPlaybackTarget } from '../../src/personal-playback.ts';
import { jamPosition, type JamSocket, type JamState, type JamTrack, type PersonalDevice } from '../../src/jam-connection.ts';
import { trackIdFromUri } from '../../src/record-ids.ts';
import type { Track } from '../../src/api.ts';

const did = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
export function song(name: string, seconds = 200): Track {
  const uri = `at://${did}/fm.plyr.track/${name}`;
  return { object: 'track', id: trackIdFromUri(uri), record: { uri, cid: `cid-${name}`, revision: null, collection: 'fm.plyr.track', rkey: name },
    metadata: { title: name, description: null, album: null, duration_seconds: seconds, created_at: '' },
    artist: { did, profile: { handle: 'artist.test', display_name: 'Artist', avatar_url: null } },
    media: {}, access: { visibility: 'public' }, metrics: { play_count: 0, like_count: 0 } };
}
type Entry = JamTrack & { key: string };
export const entryOf = (track: Track): Entry => ({ id: track.id, uri: track.record.uri, cid: track.record.cid!, key: track.metadata.title, durationMs: (track.metadata.duration_seconds ?? 0) * 1000 });

export const turn = async (times = 8) => { for (let at = 0; at < times; at++) await new Promise(resolve => setTimeout(resolve, 0)); };

const here: PersonalDevice = { clientId: 'tab', connectionId: 'tab-1', label: 'Mac · Chrome' };
const phone: PersonalDevice = { clientId: 'phone', connectionId: 'phone-1', label: 'iPhone' };

class Socket implements JamSocket {
  readyState = 1;
  onopen: JamSocket['onopen'] = null;
  onmessage: JamSocket['onmessage'] = null;
  onclose: JamSocket['onclose'] = null;
  onerror: JamSocket['onerror'] = null;
  private readonly heard: (value: Record<string, unknown>) => void;
  constructor(heard: (value: Record<string, unknown>) => void) { this.heard = heard; }
  send(value: string) { this.heard(JSON.parse(value)); }
  /** Closed here, with the other end yet to answer: a phone back from the background waits seconds for that. */
  unanswered = false;
  close() { if (this.unanswered) { this.readyState = 2; return; } if (this.readyState === 3) return; this.readyState = 3; this.onclose?.call(this as unknown as WebSocket, { code: 1006, reason: '' } as CloseEvent); }
  receive(value: object) { if (this.readyState === 1) this.onmessage?.call(this as unknown as WebSocket, new MessageEvent('message', { data: JSON.stringify(value) })); }
}

/**
 * One tab against an account queue whose answers wait until `answer()`, so a test can look at the screen in between.
 * The queue follows the coordinator's rules (services/api/src/internal/jams/personal.zig): a command names the play it
 * was made in, and only some may land in a later one.
 */
export function slowQueue(tracks: Track[], { index = 0, positionMs = 0, playing = true, output = 'tab' as 'tab' | 'phone', known = tracks, repeat = 'off' as 'off' | 'all' | 'one', saved = -1 } = {}) {
  let state: JamState = { epoch: 'personal', revision: 1, occurrence: 1, queue: tracks.map(entryOf), index, playing, positionMs, updatedAtMs: Date.now(),
    personal: { explicitEnd: tracks.length, tailKind: null, label: null, repeat, keepPlaying: false, cursor: null,
      output: output === 'tab' ? { clientId: 'tab', connectionId: 'tab-1' } : { clientId: 'phone', connectionId: 'phone-1' }, disconnected: false, devices: [phone, here] } };
  const outbox: object[] = [];
  const outcomes: string[] = [];
  const commands: Record<string, unknown>[] = [];
  let socket!: Socket;
  let admissions = Promise.resolve();
  let letIn = () => {};
  const message = (value: object = {}) => ({ type: 'state', state: structuredClone(state), serverTimeMs: Date.now(), ...value });
  function change(next: Partial<JamState>, personal: Partial<NonNullable<JamState['personal']>> = {}) {
    state = { ...state, positionMs: Math.round(jamPosition(state, Date.now())), updatedAtMs: Date.now(), ...next, revision: state.revision + 1, personal: { ...state.personal!, ...personal } };
    outbox.push(message());
  }
  function apply(command: Record<string, unknown>): string {
    const rebases = ['enqueue', 'removeEntry', 'removeEntries', 'restoreEntries', 'moveEntry', 'playContext', 'selectTrack', 'setRepeat', 'setContinuation'].includes(command.action as string);
    if (!rebases && command.occurrence !== state.occurrence) return 'conflict';
    const mine = command.moveOutput === false ? {} : { output: { clientId: 'tab', connectionId: 'tab-1' }, disconnected: false };
    const started = { positionMs: 0, occurrence: state.occurrence + 1 };
    switch (command.action) {
      case 'play': if (state.playing && (command.moveOutput === false || state.personal!.output?.clientId === 'tab')) return 'noop'; change({ playing: true }, mine); return 'applied';
      case 'pause': if (!state.playing) return 'noop'; change({ playing: false }); return 'applied';
      case 'seek': case 'progress': change({ positionMs: command.positionMs as number }); return 'applied';
      case 'advance': change(state.index + 1 < state.queue.length ? { index: state.index + 1, ...started } : { playing: false }); return 'applied';
      case 'selectTrack': { const at = state.queue.findIndex(entry => entry.key === command.entryKey); if (at < 0) return 'invalid'; change({ index: at, playing: command.playing as boolean, ...(at === state.index ? {} : started) }, mine); return 'applied'; }
      case 'playContext': { const queue = command.queue as Entry[], at = command.index as number, picks = state.queue.slice(state.index + 1, state.personal!.explicitEnd);
        change({ queue: [queue[at], ...picks, ...(command.label ? queue.slice(at + 1).filter(entry => !picks.some(pick => pick.uri === entry.uri)) : [])], index: 0, playing: command.playing as boolean, ...started, positionMs: (command.positionMs as number | undefined) ?? 0 }, { ...mine, explicitEnd: 1 + picks.length, ...(command.label ? { tailKind: 'collection' as const, label: command.label as string } : { tailKind: null, label: null }) }); return 'applied'; }
      case 'enqueue': { const end = state.personal!.explicitEnd; change({ queue: [...state.queue.slice(0, end), command.entry as Entry, ...state.queue.slice(end)] }, { explicitEnd: end + 1 }); return 'applied'; }
      case 'removeEntry': { const at = state.queue.findIndex(entry => entry.key === command.entryKey); if (at <= state.index) return 'invalid'; change({ queue: state.queue.filter((_, index) => index !== at) }, { explicitEnd: state.personal!.explicitEnd - 1 }); return 'applied'; }
      case 'removeEntries': { const keys = command.entryKeys as string[], gone = (entry: Entry, at: number) => at > state.index && keys.includes(entry.key), end = state.personal!.explicitEnd - state.queue.slice(0, state.personal!.explicitEnd).filter((entry, at) => gone(entry as Entry, at)).length, queue = state.queue.filter((entry, at) => !gone(entry as Entry, at));
        change({ queue }, { explicitEnd: end, ...(end === queue.length ? { tailKind: null, label: null } : {}) }); return 'applied'; }
      case 'restoreEntries': { if (state.queue.some(entry => (command.queue as Entry[]).some(back => back.key === entry.key))) return 'noop'; const back = (command.queue as Entry[]).map(entry => ({ ...entry, ...(command.from && !command.tail ? { from: command.from as Entry['from'] } : {}) })), end = state.personal!.explicitEnd, before = state.queue.findIndex(entry => entry.key === command.beforeKey);
        if (command.tail) change({ queue: [...state.queue.slice(0, end), ...back] }, { tailKind: 'collection', label: (command.from as { label: string }).label });
        else { const at = before < 0 ? end : before; change({ queue: [...state.queue.slice(0, at), ...back, ...state.queue.slice(at)] }, { explicitEnd: end + back.length }); } return 'applied'; }
      case 'setRepeat': change({}, { repeat: command.repeat as 'off' | 'all' | 'one' }); return 'applied';
      case 'setContinuation': change({}, { keepPlaying: command.keepPlaying as boolean }); return 'applied';
      case 'transfer': change({ playing: true }, command.target ? { output: { clientId: 'phone', connectionId: 'phone-1' } } : mine); return 'applied';
      default: return 'invalid';
    }
  }
  const open = () => { socket = new Socket(command => {
    if (command.type === 'ping') return;
    commands.push(command);
    const outcome = apply(command);
    outcomes.push(`${command.action} ${outcome}`);
    outbox.push(message({ type: 'result', id: command.id, outcome }));
  }); return socket; };

  // the tab, as the web player holds it
  let queue: Track[] = [];
  let at = -1;
  let time = 0;
  let sounding = false;
  let ready = false;
  let loading = 0;
  const errors: string[] = [];
  const seeks: number[] = [];
  const loads: string[] = [];
  let keepLoading: Promise<void> | undefined;
  const target: PersonalPlaybackTarget = {
    get current() { return queue[at]; }, get ready() { return ready; }, suspended: false, repeat: 'off', keepPlaying: false,
    position: () => time, duration: () => queue[at]?.metadata.duration_seconds ?? 0, playing: () => sounding, listen: () => undefined, carry: () => {},
    load: async (list, index) => { loads.push(list[index].metadata.title); const begun = ++loading; time = 0; sounding = false; ready = false; await keepLoading; if (begun !== loading) return false; ready = true; return true; },
    loaded: async () => {}, seek: async seconds => { seeks.push(seconds); time = seconds; }, play: () => { sounding = true; }, pause: () => { sounding = false; },
    setQueue: (list, index) => { queue = list; at = index; }, setRepeat(value) { this.repeat = value; }, error: text => { errors.push(text); },
  };
  let resolving: (() => void)[] | undefined;
  const model = createPersonalPlayback({
    target: () => target,
    account: () => ({ did, ready: true, accountSync: true, join: async () => { await admissions; return { ticket: 'test', websocketUrl: 'wss://test', connectionId: 'tab-1' }; } }),
    id: () => crypto.randomUUID(),
    storage: { load: async () => saved < 0 ? null : { version: 1, owner: did, updatedAt: Date.now(), position: positionMs / 1000, repeat, keepPlaying: false,
      state: { entries: tracks.map(track => ({ key: track.metadata.title, track })), index: saved, explicitEnd: tracks.length } }, loadMutations: async () => [], saveMutations: async (_, entries) => entries, save: async () => {}, progress: async () => {} },
    consumeLogin: () => false, socket: open,
    resolve: async ids => { if (resolving) await new Promise<void>(resolve => resolving!.push(resolve)); return { data: tracks.filter(track => ids.includes(track.id)), missing: [] }; },
    recent: async () => ({ object: 'list', data: [], has_more: false }),
  });
  state = { ...state, personal: { ...state.personal!, output: output === 'tab' ? { clientId: model.clientId, connectionId: 'tab-1' } : state.personal!.output,
    devices: [phone, { ...here, clientId: model.clientId }] } };
  const mineIs = (clientId?: string) => clientId === model.clientId || clientId === 'tab';
  // the coordinator above says 'tab'; the model picked its own id
  const asModel = (value: object) => JSON.parse(JSON.stringify(value).replaceAll('"clientId":"tab"', `"clientId":"${model.clientId}"`)) as object;
  let stop: (() => void) | undefined;

  return {
    model, target, seeks, loads, errors, outcomes, commands,
    /** `before` runs with the saved queue on screen (`saved` is the index it was left at), ahead of the queue's first answer. */
    async start(before = () => {}) { if (known !== tracks) resolving = []; stop = model.start(); await turn(); before(); outbox.push(message()); await this.answer(); },
    stop() { stop?.(); },
    /** The queue's answers so far reach the tab. `count` lets only the oldest through. */
    async answer(count = Infinity) {
      for (let sent = 0; sent < count && outbox.length; sent++) { socket.receive(asModel(outbox.shift()!)); await turn(); }
    },
    /** Every answer, and every command those answers let out. */
    async settle() { for (let round = 0; round < 20; round++) { await turn(); if (!outbox.length) return; await this.answer(); } },
    resolveTracks: async () => { const waiting = resolving ?? []; resolving = undefined; for (const resolve of waiting) resolve(); await turn(); },
    holdAudio() { let release = () => {}; keepLoading = new Promise<void>(resolve => { release = resolve; }); return async () => { keepLoading = undefined; release(); await turn(); }; },
    /** The connection drops with whatever was on its way; `reconnect` lets the tab back in. */
    drop() { admissions = new Promise<void>(resolve => { letIn = resolve; }); outbox.length = 0; socket.close(); },
    /** The connection is on its way to closed and nobody has said so yet. */
    closing() { admissions = new Promise<void>(resolve => { letIn = resolve; }); outbox.length = 0; socket.unanswered = true; socket.close(); },
    /** The queue can't be reached until `reconnect`. `begin` opens the tab all the same. */
    unreachable() { admissions = new Promise<void>(resolve => { letIn = resolve; }); },
    async begin() { stop = model.start(); await turn(); },
    async reconnect() { const before = socket; letIn(); while (socket === before) await new Promise(resolve => setTimeout(resolve, 20)); await turn(); outbox.length = 0; outbox.push(message()); await this.answer(); await turn(); },
    /** Someone else (or an earlier report) changes the queue. */
    elsewhere: change,
    hear(seconds: number) { time = seconds; },
    /** A drag of the scrubber, as the players do it: they move the sound themselves only when it is here. */
    drag(seconds: number) {
      if (model.seeksHere() && ready) { time = seconds; model.checkpoint(seconds); }
      model.command({ action: 'seek', positionMs: seconds * 1000 });
    },
    remote: () => state,
    mineIs,
    /** What a listener sees, worked out as the web player does. */
    screen() {
      const snapshot = model.getSnapshot();
      if (model.hasRemoteClock()) time = model.position();
      return { title: queue[at]?.metadata.title, position: Math.round(snapshot.restoredPosition ?? time), duration: snapshot.remote ? model.duration() : target.duration(),
        playing: snapshot.elsewhere ? snapshot.elsewhere.playing : sounding, waiting: snapshot.waiting, repeat: target.repeat, keepPlaying: model.keepPlaying() };
    },
  };
}
