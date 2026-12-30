import { sayFailure } from './plain-error.ts';
import type { Page, Track } from './api.ts';
import { catalogRevision, subscribeCatalogChanges } from './catalog/changes.ts';
import { EarlyIntents } from './early-intents.ts';
import { jamPosition, type AccountJam, type JamConnectionOptions, type JamState, type PersonalDevice, type PlaybackIntent } from './jam-connection.ts';
import { isListen, type Listen } from './listening-session.ts';
import { PersonalQueue, queueReference } from './personal-queue.ts';
import { recordPlayback } from './playback-diagnostics.ts';
import { queueCheckpoint, type QueueCheckpoint, type QueueStorage } from './queue-checkpoint.ts';
import { QueueContinuation } from './queue-continuation.ts';
import * as queue from './queue-state.ts';

export interface PersonalPlaybackTarget {
  current?: Track;
  ready: boolean;
  position(): number;
  playing(): boolean;
  /** 'gone' when nothing is at the track's address: the player says nothing then, the queue goes on or says so. */
  load(tracks: Track[], index: number): Promise<boolean | 'gone'>;
  /** Plays the listener's only-you track from `seconds` on the player those have, with this queue waiting until `goOn`. */
  visit?(track: Track, seconds: number): void;
  /** Another device plays the queue now: the visit is over, and the player shows the queue again. */
  endVisit?(): void;
  loaded(): Promise<void>;
  /** Gets the track's audio ready at `seconds` without a sound or a sign of it, so a `load` that follows has it at once.
   *  Asked again as the sound moves on where it plays. */
  prepare?(tracks: Track[], index: number, seconds: number): void;
  seek(seconds: number): Promise<void>;
  play(): void;
  pause(): void;
  setQueue(tracks: Track[], index: number): void;
  suspended: boolean;
  repeat: QueueCheckpoint['repeat'];
  keepPlaying: boolean;
  duration(): number;
  /** The play this device is counting. */
  listen(): Listen | undefined;
  /** Go on counting a play another device began, instead of starting a new one. */
  carry(listen: Listen): void;
  setRepeat(value: QueueCheckpoint['repeat']): void;
  error(message: string): void;
}

const GONE = 'this track is unavailable';

export type QueueSeed = ReturnType<PersonalQueue['seed']>;

export interface PersonalPlaybackAccount {
  did: string | null;
  ready: boolean;
  accountSync: boolean;
  join?(client: string, initial: QueueSeed | undefined, resumePlaying: boolean): ReturnType<JamConnectionOptions['admit']>;
}

interface Options {
  target(): PersonalPlaybackTarget;
  account(): PersonalPlaybackAccount;
  storage: QueueStorage;
  id(): string;
  resolve(ids: string[], signal?: AbortSignal): Promise<{ data: Track[]; missing: string[] }>;
  /** The signed-in listener's own only-you copy of the track that was at this public id. */
  hidden?(id: string): Promise<Track | undefined>;
  recent(cursor?: string, signal?: AbortSignal): Promise<Page<Track>>;
  consumeLogin(): boolean;
  socket: NonNullable<JamConnectionOptions['socket']>;
}

interface Snapshot {
  state: queue.QueueState<Track>;
  remote?: JamState;
  outputElsewhere: boolean;
  /** The open device that holds the sound when it is not this one, playing or paused. */
  elsewhere?: { clientId: string; label: string; playing: boolean };
  /** Every open device of the account, this one included, for the "play on" list. */
  devices: PersonalDevice[];
  /** The jam the account is in, on this device or another. */
  jam?: AccountJam;
  restoredPosition?: number;
  queueError?: string;
  waiting: boolean;
  /** The account queue's keep playing switch, a change made here included before the queue has it. */
  keepPlaying?: boolean;
}

export function createPersonalPlayback(options: Options) {
  const { target: playback } = options;

  let snapshot: Snapshot = { state: queue.emptyQueue(), waiting: false, outputElsewhere: false, devices: [] };
  const listeners = new Set<() => void>();
  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }
  function update<K extends keyof Snapshot>(key: K, value: Snapshot[K]) {
    if (Object.is(snapshot[key], value)) return;
    snapshot = { ...snapshot, [key]: value };
    for (const listener of listeners) listener();
  }
  /** The entry just pressed, from the press until its audio is asked for. The sound (and the account queue) are still on
   *  the track before it, so their position and length are not this track's. */
  let opening = '';
  function open(state: queue.QueueState<Track>) {
    update('state', state);
    opening = state.entries[state.index]?.key ?? '';
    update('restoredPosition', 0);
  }
  function opened() {
    if (!opening) return;
    opening = '';
    update('restoredPosition', sought?.position);
  }
  function show(state: queue.QueueState<Track>) {
    if (state.entries[state.index]?.key !== opening) opened();
    update('state', state);
  }
  /** Shows a queue and hands it to the player. */
  function put(state: queue.QueueState<Track>) {
    show(state);
    playback().setQueue(state.entries.map(entry => entry.track), state.index);
  }
  /** What plays here since a press the account queue has yet to take, whether it is slow or away. Until it does, the
   *  queue's own state is the track before: applying that would put its title, and its position, on this sound. */
  let ahead: { key: string; context?(): PlaybackIntent } | undefined;
  /** A seek the account queue has yet to take: until it does, the queue's own position is from before it. One made while
   *  its track is still on its way here is where that track starts. */
  let sought: { key: string; position: number } | undefined;
  /** Play or pause just asked of the device that holds the sound, shown until that device's queue answers. */
  let steered: { playing: boolean } | undefined;
  /** The pressed entry's audio on its way in here, so the queue taking the press doesn't start it over. */
  let arriving = '';
  /** The entry last asked for here whose sound has yet to come, or never did: the player still holds the track before it. */
  let unheard = '';
  /** Counts loads made here, so an overtaken load of the same entry doesn't end the newer one's wait. */
  let arrivals = 0;
  /** Counts drags of a sound playing ahead of the queue, so one made as the queue catches up still reaches it. */
  let drags = 0;
  let session: PersonalQueue | undefined;
  const client = options.id();
  let generation = 0;
  let loaded = '';
  let visiting = false; // the player those have plays the only-you track this queue waits at
  let synchronization = 0;
  let source = '';
  // A play made before the account queue starts would otherwise hold the loading state until it does, however long that takes.
  const early = new EarlyIntents(intent => {
    const tracks = intent.collection ?? [intent.track];
    const at = Math.max(0, tracks.findIndex(item => item.id === intent.track.id));
    update('waiting', false);
    playback().setQueue(tracks, at);
    void playback().load(tracks, at).then(async ready => {
      if (ready === 'gone') playback().error(GONE);
      if (ready !== true) return;
      const position = takeDrag();
      if (position !== undefined) { await playback().loaded(); await playback().seek(position); }
      playback().play();
    }).catch(error => playback().error(sayFailure(error, 'could not start playback')));
  }, undefined, () => ({ account: source === 'anonymous' ? 'signed out' : source ? 'signed in' : 'not started' }));
  /** Where a play made before the account queue starts was dragged to. */
  let earlyDrag: number | undefined;
  function takeDrag() {
    const position = earlyDrag;
    if (position !== undefined) { earlyDrag = undefined; update('restoredPosition', undefined); }
    return position;
  }
  const continuation = new QueueContinuation(options.recent);
  let continuing: Promise<void> | undefined;
  let mirrored: boolean | undefined;
  let context = '';
  let owned = false;
  let takeover = false;
  let pausedHere = false;
  /** Play was pressed here and the queue has yet to show it. */
  let playAsked = false;
  /** The press of play on a paused track that the queue has yet to answer. */
  let replaying = 0;
  let playRequest = 0;
  /** The play that ended here, until the queue answers the move past it: an older state still says it plays. */
  let finished = '';
  /** A press the account queue has yet to answer: the entry, and whether it plays or waits. Only its own answer ends it: a
   *  state on the same entry may be from a press before it. */
  let pressed: { key: string; playing: boolean } | undefined;
  let held = false;
  let deferred: { key: string; position: number } | undefined = undefined;

  function start() {
    const auth = options.account();
    if (!auth.ready) return;
    const account = auth.did ?? 'anonymous';
    early.retainCollectionsFor(account);
    playRequest++;
    pressed = undefined;
    update('waiting', early.hasPlay());
    update('queueError', undefined);
    held = false;
    pausedHere = playAsked = false;
    const previous = session;
    const returning = !!auth.did && options.consumeLogin();
    const adopting = !!auth.did && (source === 'anonymous' || returning);
    let adopt: QueueCheckpoint | undefined = adopting && !returning && previous ? { version: 1, owner: account, updatedAt: Date.now(),
      state: previous.state, position: localPosition(), repeat: playback().repeat, keepPlaying: playback().keepPlaying } : undefined;
    previous?.close();
    continuation.reset();
    continuing = undefined;
    mirrored = undefined;
    context = '';
    source = account;
    const version = ++generation;
    let current: PersonalQueue;
    const stale = () => generation !== version;
    const synchronizing = { key: '', requested: 0 };
    let importing = false;
    let imported = false;
    let adoptAudio = adopting;
    let resuming = false;
    loaded = adopting ? loaded : '';
    owned = false; update('remote', undefined);
    update('outputElsewhere', false);
    update('elsewhere', undefined);
    update('devices', []);
    update('jam', undefined);
    opening = ''; ahead = undefined; sought = undefined; steered = undefined; arriving = ''; deferred = undefined; update('restoredPosition', earlyDrag); update('keepPlaying', undefined);
    let skipped = ''; const skip = (reason: string) => { if (reason !== skipped) recordPlayback('queue apply skipped', { reason }); skipped = reason; };

    let passing = '';
    /** The account queue is playing an entry here whose track isn't at its address. */
    async function passOver(wire: JamState) {
      const key = playOf(wire);
      if (passing === key) return;
      passing = key;
      const { entries, index } = current.state;
      const request = synchronization;
      const here = () => !stale() && request === synchronization && !!current.wire && playOf(current.wire) === key && !(playback().suspended || held);
      if (!await lost(current, entries, index, 1, here) && here()) current.command({ action: 'pause' });
      if (passing === key) passing = '';
    }

    async function apply(wire: JamState, force: boolean) {
      if (visiting && !stale() && wire.playing && wire.personal?.output && wire.personal.output.clientId !== client) { visiting = false; playback().endVisit?.(); }
      if (stale() || importing || (playback().suspended || held) || !wire.personal) return skip(stale() ? 'stale' : importing ? 'importing' : held ? 'held' : playback().suspended ? 'suspended' : 'not personal');
      if (ahead) return skip('playing ahead of the queue'); // `heard` hands the queue on once it has the press
      if (pressed) return skip('pending play'); // its own answer settles it
      if (adopt?.state.entries.length && !imported && wire.queue[wire.index]?.key !== adopt.state.entries[adopt.state.index]?.key) return skip('adopting');
      const mine = wire.personal.output?.clientId === client;
      if (sought && wire.queue[wire.index]?.key !== sought.key) sought = undefined;
      // a pause made here belongs to the sound here: once another device takes it, sending it back must play
      if (!mine && wire.personal.output && !wire.personal.disconnected) pausedHere = false;
      if (mine && resuming) return skip('resuming');
      if (mine && pausedHere && wire.playing) {
        if (current.online) {
          current.command({ action: 'pause' });
          // paused before it was ever heard here: it waits at its beginning, not where the trip to the queue took it
          if (loaded !== playOf(wire) && !sought) seek(wire.positionMs / 1000);
        }
        return skip('paused here');
      }
      // once the queue shows the pause made here, it has landed: a later play is someone's press (another device's play
      // button steers this one), not a stale echo to undo
      if (mine && !wire.playing) pausedHere = false;
      if (!mine || wire.playing) playAsked = false;
      // the queue as it was before the play pressed here: the sound goes on, and the play's own answer settles it
      if (mine && !wire.playing && replaying && replaying === playRequest && loaded === playOf(wire)) return skip('play on its way');
      if (mine && wire.playing && finished === playOf(wire)) return skip('finished here');
      const becameOwner = mine && !owned;
      owned = mine;
      takeover = mine && (takeover || becameOwner);
      update('outputElsewhere', !!wire.playing && !mine);
      noteDevices(wire);
      update('remote', wire);
      const scope = wire.queue[0]?.key ?? '';
      if (scope !== context || becameOwner) { context = scope; continuation.reset(wire.personal.cursor); }
      playback().setRepeat(current.setting('setRepeat')?.repeat ?? wire.personal.repeat);
      if (!mine) playback().pause();
      const ref = wire.queue[wire.index];
      // audio that was here before its track moved goes on: only a new start needs the address
      const here = ref && current.isMissing(ref.id) && loaded === playOf(wire) && playback().ready ? playback().current : undefined;
      const track = ref && (current.cache.get(ref.id) ?? (here?.id === ref.id ? here : undefined));
      if (!ref || !track) {
        if (ref && current.isMissing(ref.id)) {
          if (mine && wire.playing) { if (arriving !== ref.key) void passOver(wire); }
          else if (!current.hiddenCopy(ref.id)) playback().error(GONE);
        }
        return skip(!ref ? 'no entry' : current.isMissing(ref.id) ? 'track missing' : 'track not resolved yet');
      }
      // while another device plays, the clock here runs on its own (hasRemoteClock); a paused one holds still
      if (!mine) {
        opening = '';
        update('restoredPosition', sought ? sought.position : steered ? snapshot.restoredPosition : wire.playing ? undefined : jamPosition(wire, current.position(Date.now())) / 1000);
        // the sound may be asked for here next: have it ready where it plays
        if (snapshot.elsewhere && !snapshot.waiting && !ahead && !arriving) playback().prepare?.(current.state.entries.map(entry => entry.track), current.state.index, jamPosition(wire, current.position(Date.now())) / 1000);
        return skip('output elsewhere');
      }
      const key = playOf(wire);
      // the press this device went ahead with: its sound is on its way
      const mineAlready = arriving === ref.key;
      if (mineAlready || adoptAudio && playback().ready && playback().current?.id === ref.id && playback().playing()) loaded = key;
      adoptAudio = false;
      const newSource = loaded !== key;
      if (!newSource && (mineAlready || sought || !force && !becameOwner)) {
        // audio still on its way starts itself once it is here, where another device moved it meanwhile
        if (arriving === ref.key) {
          if (force && !sought && current.online) { sought = { key: ref.key, position: wire.positionMs / 1000 }; update('restoredPosition', sought.position); }
          return;
        }
        if (mine && wire.playing && !playback().playing()) playback().play();
        else if (!wire.playing) playback().pause();
        return;
      }
      if (synchronizing.key === key) { synchronizing.requested++; return skip('already loading'); }
      synchronizing.key = key;
      skip(''); recordPlayback('queue apply', { newSource, playing: wire.playing });
      const request = ++synchronization;
      const reapply = synchronizing.requested;
      let started: JamState | undefined; // the state new audio took its start from
      try {
        const position = sought?.position ?? (newSource ? wire.positionMs : jamPosition(wire, current.position(Date.now()))) / 1000;
        opening = '';
        update('restoredPosition', position);
        if (newSource) {
          const tracks = current.state.entries.map(entry => entry.track);
          const ready = await playback().load(tracks, current.state.index);
          if (ready === 'gone' && !stale() && request === synchronization) void passOver(wire);
          if (ready !== true) return;
          await playback().loaded();
          if (request === synchronization) unheard = '';
        }
        if (stale() || request !== synchronization || (playback().suspended || held)) return;
        const latest = current.wire;
        if (!latest || latest.occurrence !== wire.occurrence) return;
        // nothing was heard while the audio loaded, so the queue's clock running on, alone or carried by an edit, doesn't move the start
        const at = sought ? sought.position : newSource ? (carried(wire, latest) ? wire : latest).positionMs / 1000 : jamPosition(latest, current.position(Date.now())) / 1000;
        if (newSource) started = latest;
        if (newSource || Math.abs(playback().position() - at) > 0.75) await playback().seek(at);
        if (stale() || request !== synchronization || (playback().suspended || held)) return;
        const settled = current.wire;
        if (!settled || settled.occurrence !== wire.occurrence) return;
        loaded = key;
        // only when the sound arrives here: later states echo this device's own reports, which can lag a repeat
        if ((newSource || takeover) && settled.personal?.output?.clientId === client) {
          takeover = false;
          if (isListen(settled.personal.listen)) playback().carry(settled.personal.listen);
        }
        if (newSource && settled.playing && settled.personal?.output?.clientId === client) current.command(progressIntent(current, at));
        if (sought && snapshot.restoredPosition === sought.position && Math.abs(playback().position() - sought.position) > 0.75) await playback().seek(sought.position); // moved while the audio settled
        update('restoredPosition', undefined);
        if (settled.personal?.output?.clientId === client && settled.playing && !pausedHere) playback().play();
        else playback().pause();
      } catch (error) { if (!stale()) playback().error(sayFailure(error, 'could not restore playback')); }
      finally {
        // a load that a newer skip overtook leaves the newer one's mark alone, or its track is loaded twice
        if (synchronizing.key === key) synchronizing.key = '';
        if (!stale() && (reapply !== synchronizing.requested || current.wire?.occurrence !== wire.occurrence) && current.wire) void apply(current.wire, takeover || !started || !carried(started, current.wire));
      }
    }

    const join = auth.accountSync ? auth.join : undefined;
    current = new PersonalQueue({ owner: account, storage: options.storage, id: options.id, client: client,
      resolve: options.resolve,
      error: message => { if (!stale()) update('queueError', message); },
      changed: (state, checkpoint) => {
        if (stale() || importing || early.length) return;
        if (pressed) {
          // an edit made while a press is on its way shows around the pressed entry
          const { key } = pressed;
          const index = state.entries.findIndex(entry => entry.key === key);
          if (index >= 0) put({ ...state, index });
          return;
        }
        if (ahead && state.entries[state.index]?.key !== ahead.key) return;
        if (adopt?.state.entries.length && !imported && current.wire && current.wire.queue[current.wire.index]?.key !== adopt.state.entries[adopt.state.index]?.key) return;
        show(state);
        if ((playback().suspended || held)) return;
        playback().setQueue(state.entries.map(entry => entry.track), state.index);
        if (checkpoint && (!auth.did || !auth.accountSync) && state.entries.length && (!adopting || returning)) {
          playback().setRepeat(checkpoint.repeat);
          synchronization++;
          const entry = state.entries[state.index];
          const length = entry.track.metadata.duration_seconds;
          const position = length && checkpoint.position > length - 5 ? 0 : checkpoint.position;
          deferred = { key: entry.key, position };
          update('restoredPosition', position);
        } else if (checkpoint && !adopting && !playback().ready && awaited(current)) update('restoredPosition', checkpoint.position); // the queue's first answer has the last word
      },
      jam: jam => { if (!stale()) update('jam', jam); },
      connected: async wire => {
        update('queueError', undefined);
        const went = !!ahead;
        if (ahead) {
          resuming = false; // the press itself goes out, with where it has got to
          await heard(current, ahead);
          if (stale()) return;
        } else if (pausedHere && wire.personal?.output?.clientId === client && wire.playing) {
          resuming = false;
          await current.dispatch({ action: 'pause' });
          if (current.wire) void apply(current.wire, true);
          return;
        }
        // the account's keep playing switch follows this device's setting, which follows the account's saved one
        mirrored = playback().keepPlaying;
        if (wire.personal && wire.personal.keepPlaying !== mirrored) void current.edit({ action: 'setContinuation', keepPlaying: mirrored });
        if (resuming) {
          resuming = false;
          // another device may have moved the queue on while this one was away: where the sound here got to is only the old track's
          if (wire.personal?.output?.clientId === client && loaded === playOf(wire)) await current.dispatch(progressIntent(current, playback().position()));
          if (current.wire) void apply(current.wire, false);
        }
        if (imported || !adopt?.state.entries.length) return;
        imported = true;
        if (wire.queue[wire.index]?.key === adopt.state.entries[adopt.state.index]?.key) return;
        importing = true;
        try {
          const state = adopt.state;
          current.remember(state.entries.map(entry => entry.track));
          for (const entry of state.entries.slice(state.index + 1, queue.explicitEnd(state))) await current.edit({ action: 'enqueue', entry: queueReference(entry.track, entry.key, entry.from) });
          if (went || pressed || ahead) return;
          const result = await current.dispatch({ action: 'playContext', queue: state.entries.map(entry => queueReference(entry.track, entry.key)),
            index: state.index, label: state.tail?.label, playing: !returning && playback().playing(), positionMs: Math.round(adopt.position * 1000) });
          if (!result) playback().error('could not restore your listening queue');
        } catch { playback().error('could not restore your listening queue'); }
        finally {
          importing = false;
          if (!stale()) { show(current.state); if (!(playback().suspended || held)) playback().setQueue(current.state.entries.map(entry => entry.track), current.state.index); }
          if (current.wire) void apply(current.wire, true);
        }
      },
      remote: (state, force) => { if (!stale()) { update('remote', state); update('keepPlaying', keepPlaying()); void apply(state, force); } },
      hidden: options.hidden,
      ...(auth.did && join ? { connect: { socket: options.socket, admit: () => {
        resuming = owned && playback().playing() && !(playback().suspended || held);
        return join(client, current.wire ? undefined : { ...current.seed(), playing: adopting && playback().playing() }, resuming);
      } } } : {}),
    });
    session = current;
    const shown = () => auth.did ? `${catalogRevision(auth.did, 'tracks')}|${catalogRevision(auth.did, 'profile')}` : '';
    let seen = shown();
    const stopChanges = auth.did ? subscribeCatalogChanges(auth.did, () => {
      if (seen === shown()) return;
      seen = shown();
      void current.reread(auth.did!);
    }) : undefined;
    const starting = returning ? options.storage.load('anonymous').then(value => {
      const checkpoint = queueCheckpoint(value, 'anonymous');
      if (checkpoint) adopt = { ...checkpoint, owner: account };
      if (!stale()) return current.start(adopt);
    }).catch(() => { if (!stale()) return current.start(); }) : current.start(adopt);
    void Promise.resolve(starting).catch(() => {}).then(() => {
      if (stale()) return;
      for (const intent of early.drain()) {
        if (intent.kind === 'play') {
          const position = takeDrag();
          play(intent.track, intent.collection, intent.label);
          if (position !== undefined) seek(position);
        }
        else if (intent.kind === 'enqueue') enqueue(intent.track);
        else if (intent.owner === undefined || intent.owner === account) enqueueCollection(intent.tracks, intent.label);
      }
    });

    return () => {
      stopChanges?.();
      if (stale()) return;
      synchronization++;
      playRequest++;
      pressed = undefined;
      checkpoint();
      current.close();
      generation++;
    };
  }

  function keepPlaying() { return session?.setting('setContinuation')?.keepPlaying ?? session?.wire?.personal?.keepPlaying ?? playback().keepPlaying; }
  function save() {
    const target = playback();
    if (session?.wire && mirrored !== undefined && target.keepPlaying !== mirrored) setKeepPlaying(target.keepPlaying);
    if (session?.initialized && !target.suspended) void session.save(unstarted() ?? (opening ? undefined : snapshot.restoredPosition) ?? target.position(), target.repeat, keepPlaying());
  }
  function tick() {
    const current = session;
    const target = playback();
    if (!current || target.suspended || held) return;
    checkpoint();
    if (owned && !ahead && !sought && !opening && target.playing()) current.command(progressIntent(current, target.position()));
  }
  async function prepareLogin() {
    const target = playback();
    if (!session || target.suspended || held) return false;
    await session.save(localPosition(), target.repeat, keepPlaying());
    return source === 'anonymous';
  }
  function refresh() { if (!playback().suspended) session?.refresh(); }
  function configureContinuation() {
    const remote = snapshot.remote;
    if (!keepPlaying()) continuation.reset(remote?.personal?.cursor);
    if (!remote && session && !playback().keepPlaying && session.state.tail?.kind === 'generated') session.local(queue.trimGenerated(session.state));
  }
  function noteDevices(wire: JamState) {
    const personal = wire.personal;
    const devices = personal?.devices ?? [];
    if (devices.length !== snapshot.devices.length || devices.some((device, at) => device.connectionId !== snapshot.devices[at]?.connectionId || device.label !== snapshot.devices[at]?.label)) update('devices', devices);
    const output = personal && !personal.disconnected ? personal.output : null;
    // the sound on its way here is this device's already: its controls act here
    if (!output || output.clientId === client || snapshot.waiting) { update('elsewhere', undefined); return; }
    const label = devices.find(device => device.connectionId === output.connectionId)?.label ?? '';
    const was = snapshot.elsewhere;
    const playing = steered?.playing ?? wire.playing;
    if (was?.clientId !== output.clientId || was.label !== label || was.playing !== playing) update('elsewhere', { clientId: output.clientId, label, playing });
  }
  /** True while another open device holds the sound: controls here then steer that device. */
  function steering(current: PersonalQueue) {
    return !!current.wire && !owned && current.synchronized && !!snapshot.elsewhere;
  }
  /** Whether this is still the account's queue here, and not one left by signing out or closing the player. */
  function live(current: PersonalQueue) { return current === session && !current.closed; }
  /** Sends once the account queue is connected. A phone back from the background reconnects first, and a tap made
   *  meanwhile must still land instead of failing or falling back to playing here. */
  async function whenOnline(current: PersonalQueue, intent: PlaybackIntent, wanted = () => true) {
    const connected = current.online || await current.whenConnected(10_000);
    if (!live(current) || !wanted()) return false; // a newer press takes its place
    if (connected && await current.dispatch(intent)) return true;
    if (live(current) && !current.online) playback().error('couldn’t reach your other devices. try again.');
    return false;
  }
  /** Play or pause the device that holds the sound, leaving it there. */
  function steer(action: 'play' | 'pause') {
    const current = session;
    if (!current || !steering(current) || !current.wire) return false;
    const at = position();
    const mine = steered = { playing: action === 'play' };
    noteDevices(current.wire);
    update('restoredPosition', at);
    void whenOnline(current, { action, moveOutput: false }).then(() => {
      if (steered !== mine) return;
      steered = undefined;
      if (live(current)) current.refresh();
    });
    return true;
  }
  /** Bring the sound to another open device, or here when target is left out. */
  function transfer(target?: string) {
    const current = session;
    if (!current?.synchronized || !current.wire) return false;
    const toHere = !target || target === client;
    if (toHere && ahead) return command({ action: 'play' });
    if (toHere) { pausedHere = false; held = false; loaded = ''; }
    const request = pressed ? playRequest : ++playRequest; // a press on its way still lands
    if (toHere) { update('waiting', true); update('elsewhere', undefined); }
    void whenOnline(current, { action: 'transfer', ...(toHere ? {} : { target }), playing: true }).then(() => {
      if (!toHere || !live(current)) return;
      if (!pressed && request === playRequest) update('waiting', false);
      if (!owned) current.refresh();
    });
    return true;
  }
  /** Moves the sound that plays, here or on the device that holds it. The new place shows at once and stands until the
   *  account queue has it, over any answer that was already on its way. */
  function seek(position: number) {
    const current = session;
    if (!current) return;
    // what plays here ahead of the queue is not the queue's to move: it hears where the sound is once it is back
    if (ahead && !arriving) { drags++; return; }
    const key = pressed?.key ?? ahead?.key ?? (arriving || (current.wire ? current.wire.queue[current.wire.index]?.key : awaited(current)));
    if (!key) return;
    sought = { key, position };
    if (pressed || ahead || !owned || snapshot.restoredPosition !== undefined) update('restoredPosition', position);
    if (!pressed && !ahead && !arriving) void send(current);
  }
  /** The saved track on screen until the account queue first answers: a drag on it goes out once the queue is there. */
  function awaited(current: PersonalQueue | undefined) {
    return current?.synchronized && !current.wire ? current.state.entries[current.state.index]?.key : undefined;
  }
  /** Whether a seek moves sound that is here now: not sound on another device, nor a track still on its way. */
  function seeksHere() { return (owned || !!ahead) && !pressed && !arriving; }
  async function send(current: PersonalQueue) {
    const seeking = sought;
    if (!seeking) return;
    const waits = !owned && !!current.wire;
    const connected = current.online || await current.whenConnected(waits ? 10_000 : 120_000);
    if (sought !== seeking || !live(current)) return;
    if (current.wire && current.wire.queue[current.wire.index]?.key !== seeking.key) { sought = undefined; current.refresh(); return; } // the queue is on another track
    const accepted = connected && await current.dispatch({ action: 'seek', positionMs: Math.round(seeking.position * 1000) });
    if (sought !== seeking || !live(current)) return;
    if (!accepted && !current.online && connected) { void send(current); return; }
    sought = undefined;
    if (!accepted && waits) playback().error('couldn’t reach your other devices. try again.');
    if (!owned || !accepted) current.refresh();
  }
  /** Whether a later state of the same play only carried its clock along: nobody moved the sound. */
  function carried(before: JamState, after: JamState) {
    return after.occurrence === before.occurrence && (after.revision === before.revision || Math.abs(after.positionMs - jamPosition(before, after.updatedAtMs)) < 1_000);
  }
  /** Names the play a state is in; `loaded` holds the one whose sound is here. */
  function playOf(wire: JamState) { return `${wire.epoch}/${wire.occurrence}/${wire.queue[wire.index]?.key}/${wire.queue[wire.index]?.cid}`; }
  function hasRemoteClock() {
    return !!snapshot.remote?.playing && !owned && !opening && !ahead && !sought && !steered && !playback().suspended && !held;
  }

  function position() {
    const current = session;
    if (sought) return sought.position;
    if (opening) return 0;
    if (steered && snapshot.restoredPosition !== undefined) return snapshot.restoredPosition;
    return current?.wire && !owned && !ahead ? jamPosition(current.wire, current.position(Date.now())) / 1000 : localPosition();
  }
  /** Where the current entry will start, while the player's own position is still the track before's. */
  function unstarted() {
    const state = session?.state, key = state?.entries[state.index]?.key;
    if (!key || key !== unheard || arriving !== key && playback().ready) return undefined;
    return sought?.key === key ? sought.position : 0;
  }
  function localPosition() {
    const pending = deferred;
    const state = session?.state;
    if (pending && state?.entries[state.index]?.key === pending.key) return pending.position;
    const start = unstarted();
    if (start !== undefined) return start;
    return !playback().ready && awaited(session) ? snapshot.restoredPosition ?? playback().position() : playback().position();
  }
  function forget() {
    if (!deferred) return;
    deferred = undefined;
    update('restoredPosition', undefined);
  }
  function defer(position: number) {
    if (early.hasPlay()) { earlyDrag = position; update('restoredPosition', position); return true; }
    if (pressed || arriving || !playback().ready && awaited(session)) { seek(position); return true; }
    const pending = deferred;
    const current = session;
    if (!pending || !current || current.state.entries[current.state.index]?.key !== pending.key) return false;
    deferred = { key: pending.key, position };
    update('restoredPosition', position);
    current.progress(position);
    return true;
  }
  function resume() {
    const current = session;
    const pending = deferred;
    if (!current || !pending || current.synchronized || current.state.entries[current.state.index]?.key !== pending.key) return false;
    pausedHere = false;
    const request = ++synchronization;
    const active = () => request === synchronization && live(current);
    const { entries, index } = current.state;
    void playback().load(entries.map(entry => entry.track), index).then(async ready => {
      if (ready === 'gone' && active()) { await lost(current, entries, index, 1, active); return; }
      if (ready !== true || !active()) return;
      await playback().loaded();
      if (!active()) return;
      unheard = '';
      await playback().seek((deferred?.key === pending.key ? deferred : pending).position);
      if (!active()) return;
      forget();
      if (pausedHere) playback().pause(); else playback().play();
    }).catch(() => playback().error('could not restore playback'));
    return true;
  }
  function duration() {
    if (opening || ahead) return snapshot.state.entries[snapshot.state.index]?.track.metadata.duration_seconds ?? 0;
    const current = session;
    const wire = current?.wire;
    return wire ? wire.queue[wire.index]?.durationMs / 1000 || current?.state.entries[current.state.index]?.track.metadata.duration_seconds || (owned ? playback().duration() : 0) : playback().duration();
  }

  function progressIntent(current: PersonalQueue, position: number): PlaybackIntent {
    const entry = current.wire?.queue[current.wire.index];
    const durationMs = Math.round(playback().duration() * 1000);
    // while the next track loads, what this device counts is still the last one
    const listen = current.wire && loaded.startsWith(`${current.wire.epoch}/${current.wire.occurrence}/`) ? playback().listen() : undefined;
    return { action: 'progress', positionMs: Math.round(position * 1000), ...(listen ? { listen } : {}),
      ...(entry && durationMs > 0 && durationMs <= 86400000 ? { entry: { ...entry, durationMs } } : {}) };
  }

  async function fillContinuation(asked = false) { // asked: a Next press at the queue's end wants a track even with keep playing off
    const current = session;
    if (!current || (playback().suspended || held) || !(asked || keepPlaying()) || current.wire && !owned) return;
    const entries = current.state.entries;
    const remaining = entries.length - current.state.index - 1;
    if (!entries.length || remaining > 2) return;
    const scope = context;
    const seen = new Set(entries.map(entry => entry.track.id));
    await continuation.prefetch(seen);
    if (session !== current || scope !== context || (playback().suspended || held) || !(asked || keepPlaying())) return;
    if (current.state.tail?.kind === 'collection' && current.state.index + 1 < current.state.entries.length) return;
    const fresh = continuation.peek(new Set(current.state.entries.map(entry => entry.track.id)));
    if (!fresh.length) return;
    current.remember(fresh);
    const entriesToAppend = fresh.map(track => ({ track, key: options.id() }));
    if (current.wire) {
      if (!owned || !await current.dispatch({ action: 'appendContinuation', queue: entriesToAppend.map(entry => queueReference(entry.track, entry.key)), cursor: continuation.nextCursor })) return;
    } else current.local(queue.appendContinuation(current.state, entriesToAppend));
    continuation.consumed(new Set(fresh.map(track => track.id)));
  }
  function ensureContinuation(asked = false) {
    continuing ??= fillContinuation(asked).catch(() => playback().error('could not load more tracks')).finally(() => { continuing = undefined; });
    return continuing;
  }

  async function next(explicit = true) {
    if (!explicit && pausedHere) return;
    const paused = pausedHere;
    if (explicit) pausedHere = false;
    const current = session;
    if (!current || (playback().suspended || held)) return;
    const shown = showing(current);
    const following = shown.index + 1 < shown.entries.length ? shown.index + 1 : playback().repeat === 'all' && shown.entries.length ? 0 : -1;
    if (steering(current)) {
      if (following >= 0) select(following, snapshot.elsewhere?.playing);
      else void whenOnline(current, { action: 'advance', moveOutput: false });
      return;
    }
    if (current.wire && !owned && !ahead && !pressed) return;
    if (explicit && following >= 0) {
      // a skip keeps playing or paused as it was last asked, whether or not the queue has heard
      select(following, pressed ? pressed.playing : !paused && (!!ahead || playAsked || !current.wire || current.wire.playing));
      return;
    }
    // a track that ends goes straight on to the one after it; only starting the same one over is left to the queue
    if (!explicit && following >= 0 && following !== shown.index && owned && playback().repeat !== 'one') { select(following); return; }
    if (following < 0 && playback().repeat !== 'all') await ensureContinuation(explicit);
    if (!live(current) || (playback().suspended || held)) return;
    const request = playRequest;
    if (current.wire && current.online) {
      const over = explicit ? '' : playOf(current.wire);
      if (over) finished = over;
      const accepted = await current.dispatch({ action: 'advance' });
      if (over && finished === over) finished = '';
      if (accepted) return;
    }
    if (request !== playRequest) return; // a press since then says what plays
    // the queue heard it and said no: something newer happened there
    if (current.online && current.wire || !live(current) || (playback().suspended || held)) return;
    if (current.state.index + 1 < current.state.entries.length) select(current.state.index + 1);
    else if (playback().repeat === 'all' && current.state.entries.length) select(0);
    else playback().pause();
  }

  function command(intent: PlaybackIntent) {
    if (intent.action === 'pause' || intent.action === 'play') {
      pausedHere = intent.action === 'pause';
      playAsked = !pausedHere;
      // a press on its way still lands, playing or paused as asked last
      if (pressed) { pressed.playing = !pausedHere; update('waiting', !pausedHere); return true; }
      if (pausedHere) { playRequest++; update('waiting', false); }
      // what plays here ahead of the queue answers at once: the queue hears how it was left when it is back
      if (ahead && session) {
        if (pausedHere) playback().pause();
        else if (arriving) return true;
        else if (playback().ready) playback().play();
        else playHere(session.state.entries, session.state.index); // it failed to load: try again
        return true;
      }
    }
    if (intent.action === 'seek') { seek(intent.positionMs / 1000); return !!session?.synchronized; }
    if (intent.action === 'play' && held) { held = false; loaded = ''; }
    const current = session;
    if (intent.action === 'play' && current?.synchronized) {
      const request = replaying = ++playRequest;
      const still = () => request === playRequest && live(current);
      // paused sound that is here goes on at once: the queue is only told
      const coming = owned && !!arriving && !!current.wire && current.wire.queue[current.wire.index]?.key === arriving; // starts itself
      const here = coming || owned && playback().ready && !!current.wire && loaded === playOf(current.wire);
      if (coming) update('waiting', false); else if (here) playback().play(); else update('waiting', true);
      if (here && !current.online) { keepOn(current); return true; }
      const sent = current.online ? current.dispatch(intent) : current.whenConnected(owned || awaited(current) ? 3_000 : undefined).then(connected => connected && still() && current.dispatch(intent));
      void sent.then(accepted => {
        if (!still()) return;
        replaying = 0;
        update('waiting', false);
        if (accepted) return;
        // no answer is no reason to stop, or not to start: the queue hears of it once it is back
        // nor is a queue that hasn't answered since the app opened: the track left here plays from where it was
        if (!current.online && (owned || awaited(current))) {
          if (here) { keepOn(current); return; }
          const at = position();
          goAhead(current, showing(current), showing(current).index);
          if (at > 0) seek(at);
          return;
        }
        current.refresh(); playback().error('could not resume playback. please try again.');
      });
      if (current.online && owned && !coming && !playback().ready) { loaded = ''; current.refresh(); }
      return true;
    }
    return current?.command(intent) ?? false;
  }
  function local(state: queue.QueueState<Track>) { session?.local(state); }
  function remember(tracks: Track[]) { session?.remember(tracks); }
  /** The queue on screen: a press it has yet to answer included. */
  function showing(current: PersonalQueue) { return pressed || ahead ? snapshot.state : current.state; }
  /** Loads and plays an entry on this device without waiting for the account queue. */
  function playHere(entries: queue.QueueEntry<Track>[], at: number, step = 1) {
    const { key, track } = entries[at];
    const arrival = ++arrivals, here = () => arriving === key && arrival === arrivals;
    synchronization++;
    loaded = '';
    arriving = unheard = key;
    void playback().load(entries.map(entry => entry.track), at).then(async answer => {
      if (answer === 'gone' && here() && session && await lost(session, entries, at, step, here)) return;
      const ready = answer === true;
      if (ready && session?.isMissing(track.id)) void session.find(track.id); // it's back: its name shows again
      while (ready && here() && sought?.key === key) {
        const { position } = sought;
        await playback().loaded();
        if (!here()) return;
        await playback().seek(position);
        if (sought?.position === position) break;
      }
      if (!here()) return;
      arriving = '';
      if (ready) unheard = '';
      if (opening === key) opened();
      if (sought?.key === key) {
        update('restoredPosition', undefined);
        if (!ahead && session?.synchronized && session.wire?.queue[session.wire.index]?.key === key) void send(session); else sought = undefined;
      }
      if (ready && !pausedHere) playback().play();
      // the queue's clock has run since the press: it hears where the sound really starts
      const wire = session?.wire;
      if (ready && !ahead && owned && wire && session?.online) { loaded = playOf(wire); session.command(progressIntent(session, playback().position())); }
    }).catch(error => {
      if (!here()) return;
      arriving = opening = ''; sought = undefined; update('restoredPosition', undefined);
      playback().error(sayFailure(error, 'could not start playback'));
    });
  }
  /**
   * An entry that was to play here has nothing at its address. The listener's own track may only have become only you: it
   * plays on the player those have, and the queue waits at the entry. Anyone else's is passed over, the way they were going.
   * False when there was nowhere to go, which it has said.
   */
  async function lost(current: PersonalQueue, entries: queue.QueueEntry<Track>[], at: number, step: number, here: () => boolean): Promise<boolean> {
    const { id } = entries[at].track, missing = current.isMissing(id);
    const found = await current.find(id);
    if (!here()) return true;
    if (found === 'listed' && missing) { // it was gone, and it's back
      if (current.synchronized) goAhead(current, showing(current), at); else playHere(current.state.entries, at, step);
      return true;
    }
    if (found === 'listed') { playback().error('could not play this track. try again.'); return false; }
    return follow(current, at, step, here, found);
  }
  async function follow(current: PersonalQueue, at: number, step: number, here: () => boolean, found: Track | 'gone', position = 0): Promise<boolean> {
    if (found !== 'gone' && playback().visit) {
      if (pausedHere) return false; // paused while it was looked for
      arriving = opening = ''; ahead = undefined; sought = undefined; update('restoredPosition', undefined);
      playback().visit!(found, position);
      visiting = held;
      return true;
    }
    const past = () => { const count = showing(current).entries.length; return step < 0 && at > 0 ? at - 1 : at + 1 < count ? at + 1 : -1; };
    if (past() < 0) { await ensureContinuation(); if (!here()) return true; }
    const to = past();
    if (to < 0 || pausedHere) { playback().error(GONE); return false; }
    select(to);
    return true;
  }
  /**
   * The sound here stopped partway, or wouldn't start: its track may have moved while its audio was still coming in. Then
   * your own goes on from the same place and anyone else's is passed over. False when the track is still where it was, so
   * the player says what went wrong.
   */
  async function brokeOff(position: number): Promise<boolean> {
    const current = session;
    if (!current || playback().suspended || held || pausedHere) return false;
    const { entries, index } = showing(current), entry = entries[index], request = playRequest;
    if (!entry || playback().current?.id !== entry.track.id) return false;
    const here = () => live(current) && request === playRequest && !playback().suspended && !held && showing(current).entries[index]?.key === entry.key;
    const found = await current.find(entry.track.id);
    if (!here()) return true;
    if (found === 'listed') return false;
    await follow(current, index, 1, here, found, position);
    return true;
  }
  /** Back from an only-you track the queue waited for: on to the entry after it, or the one before. */
  async function goOn(step: 1 | -1) {
    const current = session;
    if (!current) return;
    const request = playRequest;
    const following = () => {
      const { entries, index } = showing(current);
      if (step < 0) return Math.max(0, index - 1);
      return index + 1 < entries.length ? index + 1 : playback().repeat === 'all' && entries.length > 1 ? 0 : -1;
    };
    if (following() < 0) await ensureContinuation(true);
    if (request !== playRequest || !live(current) || playback().suspended || held) return;
    const at = following();
    if (at >= 0 && at < showing(current).entries.length) select(at);
  }
  /** Plays a track in the queue as it stands, right after the entry it's at, instead of starting a new queue from it. */
  async function playAmong(track: Track, { position = 0, playing = true } = {}) {
    const begin = (start: () => void) => { start(); if (!playing) pausedHere = true; if (position > 0) seek(position); };
    const current = session;
    if (!current?.initialized || source !== (options.account().did ?? 'anonymous') || current.state.index < 0) { begin(() => play(track)); return; }
    const request = playRequest;
    const existing = current.state.entries.findIndex(entry => entry.track.id === track.id);
    const key = existing < 0 ? options.id() : current.state.entries[existing].key;
    remember([track]);
    if (existing < 0) {
      const before = current.state.entries[current.state.index + 1]?.key;
      await current.editMany([{ action: 'enqueue', entry: queueReference(track, key) },
        ...(before ? [{ action: 'moveEntry' as const, entryKey: key, beforeKey: before }] : [])]);
      // the account queue can only be sent to an entry it already has
      await current.settled();
    }
    if (request !== playRequest || !live(current)) return;
    const at = showing(current).entries.findIndex(entry => entry.key === key);
    begin(() => { if (at >= 0) select(at, playing); else play(track); });
  }
  /** Plays an entry of `state` here at once. The account queue hears of it now, or as soon as it is back: the sound on
   *  this device never waits for an answer. */
  function goAhead(current: PersonalQueue, state: queue.QueueState<Track>, at: number, context?: NonNullable<typeof ahead>['context']) {
    const { key } = state.entries[at];
    const step = at < showing(current).index ? -1 : 1;
    const telling = !!ahead && !context;
    playRequest++; replaying = 0; pressed = undefined; update('waiting', false);
    if (telling && ahead) ahead.key = key; else ahead = { key, context };
    if (context) current.local({ ...state, index: at }); else current.choose(key);
    opening = key; update('restoredPosition', 0); // the player still reads the track before until this one is here
    update('elsewhere', undefined);
    put({ ...state, index: at });
    playHere(state.entries, at, step);
    if (!telling && current.online) void heard(current, ahead);
  }
  /** The sound already here goes on by itself until the account queue is back to hear of it. */
  function keepOn(current: PersonalQueue) {
    const key = showing(current).entries[showing(current).index]?.key;
    if (!key || ahead) return;
    ahead = { key };
    if (current.online) void heard(current, ahead);
  }
  /** The account queue has what went ahead here, or has moved past it. */
  function caughtUp(current: PersonalQueue) { ahead = undefined; current.takeChoice(); }
  /** Tells the account queue what has been playing here. */
  async function heard(current: PersonalQueue, mine: NonNullable<typeof ahead>): Promise<void> {
    const asked = mine.key, playing = !pausedHere;
    const accepted = await current.dispatch(mine.context?.() ?? { action: 'selectTrack', entryKey: mine.key, playing });
    if (ahead !== mine || !live(current)) return;
    // gone again before it answered: it is said once more when the queue is back
    if (!accepted && !current.online) { if (!mine.context) current.choose(mine.key); return; }
    const wire = current.wire;
    if (mine.key !== asked) { if (accepted) mine.context = undefined; return heard(current, mine); } // skipped here since
    // a skip made meanwhile went to a track that was already up next
    if (accepted && mine.context && wire?.queue[wire.index]?.key !== mine.key) { mine.context = undefined; current.choose(mine.key); return heard(current, mine); }
    if (!wire) { caughtUp(current); return; }
    const { key } = mine;
    if (wire.queue[wire.index]?.key !== key) { caughtUp(current); settle(current, key); return; }
    const dragged = drags;
    mine.context = undefined; // the queue has it; what is left to say is where the sound is
    // the sound here is that entry already, wherever it has got to
    if (playback().ready || arriving) {
      loaded = playOf(wire);
      owned = wire.personal?.output?.clientId === client;
      if (owned && playback().ready && !arriving) await current.dispatch(progressIntent(current, playback().position()));
    }
    if (ahead !== mine || !live(current)) return;
    if (!current.online) { current.choose(mine.key); return; }
    if (mine.key !== key || owned && (playing === pausedHere || dragged !== drags)) return heard(current, mine); // skipped, paused, played or dragged here meanwhile
    caughtUp(current); // only now does the queue know where the sound is: before that, its position would pull it back
    if (current.wire?.queue[current.wire.index]?.key !== key) { settle(current, key); return; } // another device moved on
    if (current.wire) { update('remote', current.wire); current.reapply(); }
  }
  /** Ends a press the account queue answered: shows its queue unless the press is already in it. */
  function settle(current: PersonalQueue, key: string) {
    const taken = current.wire?.queue[current.wire.index]?.key === key;
    const applied = !pressed && taken;
    pressed = undefined; update('waiting', false);
    if (sought?.key === key) { if (taken) void send(current); else sought = undefined; }
    if (applied) return;
    put(current.state);
    current.refresh();
  }
  function play(track: Track, collection?: Track[], label?: string) {
    held = false;
    pausedHere = false;
    ahead = undefined;
    sought = undefined;
    arriving = '';
    forget();
    label &&= queue.queueLabel(label);
    const current = session;
    if (!current || source !== (options.account().did ?? 'anonymous')) {
      takeDrag();
      early.play({ track, collection, label });
      update('waiting', true);
      playback().setQueue([track], 0);
      return true;
    }
    continuation.reset();
    continuing = undefined;
    const tracks = collection ?? [track];
    remember(tracks);
    const entries = tracks.map(track => ({ track, key: options.id() }));
    const index = tracks.indexOf(track);
    const at = index >= 0 ? index : tracks.findIndex(item => item.id === track.id);
    context = entries[at]?.key ?? '';
    const state = queue.switchContext(current.state, entries, at, label);
    if (current.synchronized) {
      const mine = entries[at].key;
      const context = (): PlaybackIntent => {
        const key = ahead?.key ?? mine; // a skip made meanwhile moves it
        return { action: 'playContext', queue: entries.map(entry => queueReference(entry.track, entry.key)), index: Math.max(entries.findIndex(entry => entry.key === key), 0) || (entries[0].key === key ? 0 : at),
          label, playing: !pausedHere, positionMs: Math.round((sought?.position ?? (arriving ? 0 : playback().position())) * 1000) };
      };
      goAhead(current, state, state.index, context);
      return true;
    }
    update('waiting', false);
    local(state);
    playHere(state.entries, state.index);
    return true;
  }
  function enqueue(track: Track) {
    if (early.hasCollection(options.account().did ?? 'anonymous')) { enqueueCollection([track]); return; }
    if (!session || source !== (options.account().did ?? 'anonymous')) { early.enqueue(track); return; }
    remember([track]);
    edit({ action: 'enqueue', entry: queueReference(track, options.id()) });
  }
  function playNext(track: Track) {
    const current = session;
    const owner = options.account().did ?? 'anonymous';
    if (!current?.initialized || source !== owner || early.hasCollection(owner) || current.state.index < 0) { enqueue(track); return; }
    remember([track]);
    const key = options.id();
    const before = current.state.entries[current.state.index + 1]?.key;
    void current.editMany([{ action: 'enqueue', entry: queueReference(track, key) },
      ...(before ? [{ action: 'moveEntry' as const, entryKey: key, beforeKey: before }] : [])]);
  }
  /** `label` is the album or list they are, which keeps them together in the queue. */
  function enqueueCollection(tracks: Track[], label?: string) {
    if (!tracks.length) return;
    update('queueError', undefined);
    const auth = options.account();
    const owner = auth.did ?? 'anonymous';
    if (!session?.initialized || source !== owner || early.hasCollection(owner)) {
      if (!early.enqueueCollection(tracks, auth.ready || auth.did ? owner : undefined, label)) update('queueError', 'there is not enough room in your queue. remove tracks and try again.');
      return;
    }
    session.remember(tracks);
    const name = label && queue.queueLabel(label);
    const from = name ? { id: options.id(), label: name } : undefined;
    void session.editMany(tracks.map(track => ({ action: 'enqueue', entry: queueReference(track, options.id(), from) })));
  }
  /** Clears one chunk of what's to come. The answer puts it back. */
  function clearChunk(chunk: queue.QueueChunk): (() => void) | undefined {
    const current = session;
    if (!current) return;
    const state = showing(current);
    const entries = state.entries.slice(Math.max(chunk.at, state.index + 1), chunk.end);
    if (!entries.length) return;
    const from = chunk.tail ? { id: options.id(), label: chunk.label || 'your queue' } : entries[0].from;
    const undo = { action: 'restoreEntries' as const, queue: entries.map(entry => queueReference(entry.track, entry.key)), beforeKey: state.entries[chunk.end]?.key ?? null,
      ...(from ? { from } : {}), ...(chunk.tail ? { tail: true } : {}) };
    void current.edit({ action: 'removeEntries', entryKeys: entries.map(entry => entry.key) });
    return () => { if (session === current) edit(undo); };
  }
  function edit(intent: Parameters<PersonalQueue['edit']>[0]) { void session?.edit(intent); }
  function setKeepPlaying(value: boolean) { mirrored = value; edit({ action: 'setContinuation', keepPlaying: value }); update('keepPlaying', session?.synchronized ? value : undefined); }
  /** Goes to an entry of the queue on screen. It shows at once, wherever it will sound. */
  function select(at: number, playing = true) {
    const current = session;
    if (!current) return;
    const state = showing(current);
    const entry = state.entries[at];
    if (!entry) return;
    const elsewhere = steering(current);
    const same = entry.key === state.entries[state.index]?.key;
    if (!elsewhere) { pausedHere = false; forget(); }
    sought = undefined;
    if (!current.synchronized) { const step = at < current.state.index ? -1 : 1; local({ ...current.state, index: at }); playHere(current.state.entries, at, step); return; }
    if (!elsewhere) {
      pausedHere = !playing;
      if (same && !ahead && playback().ready) { command({ action: playing ? 'play' : 'pause' }); return; }
      goAhead(current, state, at);
      return;
    }
    const intent: PlaybackIntent = { action: 'selectTrack', entryKey: entry.key, playing, moveOutput: false };
    if (same) { void whenOnline(current, intent); return; }
    const request = ++playRequest;
    pressed = { key: entry.key, playing };
    arriving = '';
    synchronization++;
    open({ ...state, index: at });
    playback().setQueue(state.entries.map(item => item.track), at);
    void whenOnline(current, intent, () => request === playRequest).then(() => {
      if (request === playRequest && live(current)) settle(current, entry.key);
    });
  }
  function checkpoint(position?: number) {
    const current = session;
    if (current && !(playback().suspended || held)) current.progress(position ?? (current.wire && !owned && !ahead
      ? jamPosition(current.wire, current.position(Date.now())) / 1000 : localPosition()));
  }
  function suspend() {
    const current = session;
    const entry = current?.state.entries[current.state.index];
    if (!held && !playback().suspended) {
      checkpoint();
      if (entry && !current?.wire) deferred = { key: entry.key, position: localPosition() };
    }
    held = true;
    ahead = undefined;
    sought = undefined;
    steered = undefined;
    arriving = '';
    playRequest++;
    pressed = undefined;
    update('waiting', false);
    if (owned) command({ action: 'pause' });
    owned = false;
    synchronization++;
  }

  function restore() {
    held = visiting = false;
    const current = session;
    if (!current) return;
    playback().setQueue(current.state.entries.map(entry => entry.track), current.state.index);
    if (current.wire) {
      loaded = '';
      update('restoredPosition', position());
      if (current.wire.personal?.output?.clientId === client && current.wire.playing) command({ action: 'pause' });
    } else if (deferred) update('restoredPosition', position());
  }

  return { subscribe, getSnapshot: () => snapshot, start, save, tick, prepareLogin, refresh, configureContinuation,
    ensureContinuation, hasRemoteClock, keepPlaying,
    diagnose: () => ({ waiting: snapshot.waiting, pendingPlay: !!pressed, session: !!session, synchronized: !!session?.synchronized, online: !!session?.online, owned: owned, early: early.length }), unstick: () => { playRequest++; pressed = undefined; early.drain(); update('waiting', false); }, position, duration, setKeepPlaying, checkpoint, ownsOutput: () => owned || !!ahead, seeksHere, clientId: client, steer, transfer, next, resume, defer, command, play, select, local, remember,
    enqueue, enqueueCollection, playNext,
    remove: (at: number) => { const entry = session && showing(session).entries[at]; if (entry) edit({ action: 'removeEntry', entryKey: entry.key }); },
    move: (from: number, to: number) => {
      const entries = session && showing(session).entries;
      if (!entries?.[from] || !entries[to]) return;
      edit({ action: 'moveEntry', entryKey: entries[from].key, beforeKey: entries[from < to ? to + 1 : to]?.key ?? null });
    },
    clear: () => edit({ action: 'clearPicks' }), clearChunk,
    shuffle: () => { const current = session; if (current && queue.canShuffle(current.state)) edit({ action: 'shufflePicks', queue: queue.shuffleChosen(current.state).entries.slice(current.state.index + 1, queue.chosenEnd(current.state)).map(entry => queueReference(entry.track, entry.key)) }); },
    setRepeat: (repeat: QueueCheckpoint['repeat']) => { playback().setRepeat(repeat); edit({ action: 'setRepeat', repeat }); },
    leaveJam: () => session?.leaveJam(), suspend, restore, goOn, playAmong, brokeOff,
  };
}
