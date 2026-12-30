import { PlainError, sayFailure } from './plain-error.ts';
import type { Track } from './api.ts';
import { notThere } from './moved-track.ts';
import { unavailable } from './personal-queue.ts';
import { JAM_NEEDS, JAM_RECORDS_VERSION, NEW_JAMS_RECORD, type JamNeed, type JamRecords } from './jam-records.ts';
import type { InitialJam } from './jam-space.ts';
import { MAX_QUEUE_TRACKS } from './queue-state.ts';
import { isPrivateTrack } from './track-access.ts';
import type { JamAdded } from './jam-words.ts';
import { CLOSE, createJamFollower } from './jam-follow.ts';
import { JamAccessDenied } from './jam-space.ts';
import { JamConnection, jamPosition, type JamConnectionOptions, type JamIntent, type JamLook, type JamPeople, type JamPhase, type JamQueueEdit, type JamState, type JamTrack } from './jam-connection.ts';

export interface JamPlaybackTarget {
  queue: Track[];
  index: number;
  current?: Track;
  ready: boolean;
  buffering: boolean;
  position(): number;
  playing(): boolean;
  /** 'gone' when nothing is at the track's address: the player says nothing then, the jam goes on or says so. */
  load(tracks: Track[], index: number): Promise<boolean | 'gone'>;
  loaded(): Promise<void>;
  seek(seconds: number): Promise<void>;
  play(): void;
  pause(): void;
  setQueue(tracks: Track[], index: number): void;
  clear(): void;
}

export interface ActiveJam {
  host: string;
  key: string;
  canSeek: boolean;
  phase: JamPhase;
  state?: JamState;
  /** Paused here a moment ago, and the jam hasn't answered yet. */
  pausing?: boolean;
  pendingSeekMs?: number;
  error?: string;
  /** what stands between this account and adding songs: its sign-in, or an app too old for the jam's records */
  needs?: JamNeed;
  /** who is in it right now; undefined until the coordinator says */
  here?: JamPeople;
}

export function jamTrack(track: Track, mediaDuration?: number): JamTrack | null {
  if (track.access.visibility === 'private' || track.record.uri.includes('/space/')) return null;
  const duration = mediaDuration && mediaDuration > 0 ? mediaDuration : track.metadata.duration_seconds ?? 0;
  return track.record.cid && duration > 0 && duration <= 86_400 ? { id: track.id, uri: track.record.uri, cid: track.record.cid,
    durationMs: Math.max(0, Math.round(duration * 1000)) } : null;
}

export function initialJam(track: Track, capture?: {
  tracks: readonly Track[];
  index: number;
  duration: number;
  position: number;
  playing: boolean;
}) {
  const ref = jamTrack(track, capture?.duration);
  if (!ref) return null;

  const shareable = (item: Track) =>
    jamTrack(item, item.record.uri === ref.uri ? capture?.duration : undefined) ?? [];
  const before = capture?.tracks.slice(0, capture.index).flatMap(shareable) ?? [];
  const after = capture?.tracks.slice(capture.index + 1).flatMap(shareable) ?? [];
  const seconds = capture?.position ?? 0;
  const positionMs = Number.isFinite(seconds) ? Math.min(ref.durationMs, Math.max(0, Math.round(seconds * 1000))) : 0;
  return { queue: [...before, ref, ...after], index: before.length, playing: capture?.playing ?? false, positionMs, recordsVersion: NEW_JAMS_RECORD ? JAM_RECORDS_VERSION : undefined };
}

interface JamPlaybackOptions {
  target(): JamPlaybackTarget;
  did: string | null;
  socket: NonNullable<JamConnectionOptions['socket']>;
  track(id: string): Promise<Track>;
  /** Where this account writes what it does in a jam; undefined until its sign-in allows that. */
  records(room: { host: string; key: string }): JamRecords | undefined;
  changed(jam: ActiveJam | undefined): void;
  /** Asks to join the jam a host started after the one this device was in. */
  admitTo(host: string, key: string): Promise<{ ticket: string; websocketUrl: string }>;
  /** The jam is over, and there's no other to go on to. */
  ended(): void;
}

export function createJamPlayback(options: JamPlaybackOptions) {
  const { target } = options;
  let session: JamConnection | undefined;
  let records: JamRecords | undefined;
  let arrived = false;
  let active: ActiveJam | undefined;
  let generation = 0;
  const cache = new Map<string, Track>();
  let occurrence = '';
  const follower = createJamFollower();
  let optimisticPlaying: boolean | undefined;
  let synchronizing = false;
  let synchronization = 0;
  let syncingKey = '';
  let stateVersion = 0;
  let pendingSync: { state: JamState; force: boolean; connection: JamConnection; version: number } | undefined;
  const fetching = new Map<string, Promise<Track>>();
  let saved: { queue: Track[]; index: number; position: number } | undefined;
  let previousAccount = options.did;

  function update(change: Partial<ActiveJam>) {
    if (!active) return;
    if ((Object.keys(change) as (keyof ActiveJam)[]).every(key => active?.[key] === change[key])) return;
    active = { ...active, ...change };
    options.changed(active);
  }

  /** The song that's on has run out, so there is nothing left of it to play. */
  function over(room: JamState, connection: JamConnection) {
    const song = room.queue[room.index];
    return !!song && jamPosition(room, connection.clock.serverNow()) >= song.durationMs - 250;
  }

  /** What this device was just told to do, ahead of the jam's own word. */
  function intend(playing: boolean | undefined) {
    optimisticPlaying = playing;
    update({ pausing: playing === false || undefined });
  }

  /**
   * Where the sound belongs, in seconds: where a drag here is going, or where the jam is, and only the jam's service says where
   * that is. `ahead` is where to put it so that it comes out there, by how long this device takes to make sound again.
   */
  function aim(state: JamState, connection: JamConnection) {
    const drag = active?.pendingSeekMs;
    const room = (drag ?? jamPosition(state, connection.clock.serverNow())) / 1000;
    return { room, ahead: room + (drag === undefined && state.playing ? follower.lead() : 0) };
  }

  /** Every jump of a jam's sound goes through here. */
  function jump(to: number) { follower.jumped(); return target().seek(to); }

  /** Sound that isn't on yet, away from where it should start. */
  const misplaced = (to: number) => !target().playing() && Math.abs(target().position() - to) > CLOSE;

  async function trackFor(ref: JamTrack): Promise<Track> {
    const key = `${ref.id}/${ref.cid}`;
    const cached = cache.get(key);
    if (cached) return cached;
    let pending = fetching.get(key);
    if (!pending) {
      pending = options.track(ref.id).then(track => {
        if (track.record.uri !== ref.uri) throw new PlainError('the jam track has changed');
        if (fetching.get(key) === pending) cache.set(key, track);
        return track;
      }).finally(() => { if (fetching.get(key) === pending) fetching.delete(key); });
      fetching.set(key, pending);
    }
    return pending;
  }

  async function hydrateQueue(state: JamState, version: number, connection: JamConnection) {
    const tracks: Track[] = Array(state.queue.length);
    let cursor = 0;
    try {
      await Promise.all(Array.from({ length: Math.min(4, tracks.length) }, async () => {
        for (;;) {
          const at = cursor++;
          if (at >= tracks.length || version !== stateVersion) return;
          const ref = state.queue[at];
          tracks[at] = await trackFor(ref).catch(failure => { if (notThere(failure)) return unavailable(ref, true); throw failure; });
        }
      }));
      if (version === stateVersion && connection === session) target().setQueue(tracks, state.index);
    } catch (failure) {
      if (version === stateVersion && connection === session) update({ error: sayFailure(failure, 'could not load the jam queue') });
    }
  }

  function synchronize(state: JamState, force: boolean, connection: JamConnection) {
    const key = `${state.epoch}/${state.occurrence}`;
    if (syncingKey !== key) {
      generation++;
      synchronization++;
      synchronizing = false;
      follower.unsettle();
      syncingKey = key;
    }
    pendingSync = { state, force, connection, version: ++stateVersion };
    void flushSync();
  }

  function latestSync() { return pendingSync; }

  async function flushSync() {
    if (synchronizing) return;
    synchronizing = true;
    const synchronizationId = synchronization;
    try {
      while (pendingSync && synchronizationId === synchronization) {
        let work = pendingSync;
        pendingSync = undefined;
        const request = generation;
        const connection = work.connection;
        const ref = work.state.queue[work.state.index];
        if (!ref) { target().clear(); update({ pendingSeekMs: undefined }); continue; }
        try {
          const track = await trackFor(ref);
          if (request !== generation || connection !== session) continue;
          const sameOccurrence = () => connection.state?.epoch === work.state.epoch && connection.state?.occurrence === work.state.occurrence;
          if (!sameOccurrence()) continue;
          // a jam started from what's playing, or joined while hearing the same track, takes over the sound without a gap
          const adopted = !occurrence && target().ready && target().current?.id === track.id;
          if (adopted) occurrence = `${work.state.epoch}/${work.state.occurrence}`;
          const changed = occurrence !== `${work.state.epoch}/${work.state.occurrence}` || target().current?.id !== track.id;
          if (changed || !target().ready) {
            occurrence = `${work.state.epoch}/${work.state.occurrence}`;
            const loaded = await target().load([track], 0);
            if (loaded === 'gone') { if (request === generation && connection === session) passOver(connection, work.version); continue; }
            if (!loaded) { if (request === generation && connection === session) update({ pendingSeekMs: undefined }); continue; }
            await target().loaded();
          }
          if (request !== generation || connection !== session || !sameOccurrence()) continue;
          const pending = latestSync();
          if (pending?.connection === connection && pending.state.occurrence === work.state.occurrence && pending.state.epoch === work.state.epoch) {
            work = { ...pending, force: work.force || pending.force };
            pendingSync = undefined;
          }
          const state = connection.state!;
          const { room, ahead } = aim(state, connection);
          // Sound that isn't on yet is put in its place first. Sound that's on moves only when the jam did, or when the follower,
          // after listening to it, says it's off: right after a jump it can't tell.
          if (changed || misplaced(ahead) || work.force && !adopted && Math.abs(target().position() - room) > CLOSE) await jump(ahead);
          if (request !== generation || connection !== session || !sameOccurrence()) continue;
          // The seek preview stays up until the local audio has landed on the room's echo of it, not just until
          // the echo arrives: dropping it earlier shows the old position (and the old chapter) for a moment.
          const preview = active?.pendingSeekMs;
          if (preview !== undefined && Math.abs(state.positionMs - preview) < 100) update({ pendingSeekMs: undefined });
          const desired = optimisticPlaying ?? connection.state!.playing;
          if (desired && !target().playing()) target().play();
          else if (!desired) target().pause();
          void hydrateQueue(connection.state!, work.version, connection);
        } catch (failure) {
          if (request !== generation || connection !== session) continue;
          if (notThere(failure)) passOver(connection, work.version);
          else update({ error: sayFailure(failure, 'could not play this jam'), pendingSeekMs: undefined });
        }
      }
    } finally { if (synchronizationId === synchronization) synchronizing = false; }
  }

  /** Nothing is at the current track's address. The host's player moves the room on; everyone else waits for that. */
  function passOver(connection: JamConnection, version: number) {
    const state = connection.state!;
    target().pause();
    update({ error: 'this track is unavailable', pendingSeekMs: undefined });
    void hydrateQueue(state, version, connection);
    if (active?.canSeek && state.playing && state.index + 1 < state.queue.length) connection.command({ action: 'selectTrack', index: state.index + 1 }, state);
  }

  function disconnect(left: boolean) {
    void records?.stop(left);
    records = undefined;
    arrived = false;
    generation++;
    stateVersion++;
    synchronization++;
    synchronizing = false;
    syncingKey = '';
    pendingSync = undefined;
    const connection = session;
    session = undefined;
    active = undefined;
    occurrence = '';
    optimisticPlaying = undefined;
    follower.unsettle();
    connection?.close();
  }

  function leave(restore = true) {
    disconnect(true);
    options.changed(undefined);
    target().pause();
    const solo = saved;
    saved = undefined;
    if (restore && solo?.queue[solo.index]) {
      const request = generation;
      void target().load(solo.queue, solo.index).then(async loaded => {
        if (loaded !== true || session || request !== generation) return;
        await target().loaded();
        if (!session && request === generation) { await target().seek(solo.position); target().pause(); }
      }).catch(() => undefined);
    } else target().clear();
  }

  function join(input: { host: string; key: string; admit: (named: (initial: InitialJam) => InitialJam) => Promise<{ ticket: string; websocketUrl: string }> }) {
    if (active?.host === input.host && active.key === input.key && session) return;
    const solo = saved ?? { queue: target().queue, index: target().index, position: target().position() };
    if (session) leave(false);
    saved = solo;
    for (const track of target().queue) if (track.record.cid) cache.set(`${track.id}/${track.record.cid}`, track);
    active = { host: input.host, key: input.key, canSeek: previousAccount === input.host, phase: 'connecting' };
    options.changed(active);
    const named = starting(input);
    const connection = new JamConnection({
      admit: () => input.admit(named), socket: options.socket,
      onState: (state, force) => {
        const before = active?.state;
        if (before?.epoch !== state.epoch || before.occurrence !== state.occurrence || optimisticPlaying === state.playing) intend(undefined);
        const changed = before?.epoch !== state.epoch || before.occurrence !== state.occurrence;
        update({ state, needs: needs(state), error: undefined, ...(changed ? { pendingSeekMs: undefined } : {}) });
        synchronize(state, force, connection);
      },
      onResult: (intent, outcome) => {
        if (connection !== session) return;
        if (intent.action === 'play' || intent.action === 'pause') {
          if (optimisticPlaying === (intent.action === 'play')) intend(undefined);
        }
        if (connection.state && ['applied', 'noop', 'duplicate'].includes(outcome)) synchronize(connection.state, false, connection);
      },
      onPeople: here => { if (connection === session) update({ here }); },
      onEnded: moved => { if (connection === session) void goOn(input.host, moved); },
      onPhase: phase => {
        if (connection !== session) return;
        if (phase !== 'connected') intend(undefined);
        update({ phase, ...(phase !== 'connected' ? { pendingSeekMs: undefined } : {}) });
      },
      onError: error => { if (connection === session) { intend(undefined); update({ error, pendingSeekMs: undefined }); if (active?.phase === 'connected' && connection.state) synchronize(connection.state, false, connection); } }
    });
    session = connection;
    void connection.connect();
  }

  /** The jam is over. Whoever its host lets into the one they started instead goes along to it. */
  async function goOn(host: string, key: string | undefined) {
    const over = session;
    target().pause();
    let ticket: { ticket: string; websocketUrl: string } | undefined;
    // anything but a no is tried again once this device is on its way there
    if (key) try { ticket = await options.admitTo(host, key); } catch (failure) { if (failure instanceof JamAccessDenied) key = undefined; }
    if (over !== session) return;
    const to = key;
    if (!to) { options.ended(); return; }
    join({ host, key: to, admit: async () => { const first = ticket; ticket = undefined; return first ?? options.admitTo(host, to); } });
  }

  function pickLook(look: JamLook) {
    if (active?.here && session?.pickLook(look)) update({ here: { ...active.here, look } });
  }

  function command(intent: JamIntent, expected?: JamState) {
    if (!active || !session) return false;
    if (intent.action === 'seek' && !active.canSeek) { update({ error: 'only the host can seek in this jam' }); return true; }
    if (intent.action === 'seek') {
      const room = session.state;
      const duration = room?.queue[room.index]?.durationMs;
      const positionMs = Math.max(0, Math.min(duration ?? intent.positionMs, intent.positionMs));
      update({ pendingSeekMs: positionMs });
      if (!session.command({ action: 'seek', positionMs }, expected)) update({ pendingSeekMs: undefined });
    } else session.command(intent, expected);
    return true;
  }

  /**
   * Puts songs at the end of everyone's queue, never over what's on. A song already up next stays where it is.
   * With nothing on, because the queue is empty or its last song is over, the first of them starts.
   */
  function add(tracks: Track[]): { outcome: JamAdded; count: number } | undefined {
    if (!active) return;
    const open = tracks.filter(track => !isPrivateTrack(track));
    if (!open.length) return { outcome: 'private', count: 0 };
    const room = session?.state;
    if (!room || !session?.takes()) return { outcome: 'offline', count: 0 };
    const next = new Set(room.queue.slice(room.index + 1).map(item => item.uri));
    const fresh = open.filter((track, at) => !next.has(track.record.uri) && open.findIndex(other => other.record.uri === track.record.uri) === at);
    if (!fresh.length) return { outcome: 'there', count: open.length };
    const refs = references(open.length > 1 ? fresh.filter(track => jamTrack(track)) : fresh);
    if (!refs?.length) return { outcome: 'not ready', count: 0 };
    // songs that are over make room for new ones
    const space = MAX_QUEUE_TRACKS - (room.queue.length - room.index);
    if (space <= 0) return { outcome: 'full', count: 0 };
    const added = recorded(refs.slice(0, space));
    if (!added?.length) return { outcome: 'not ready', count: 0 };
    for (const track of fresh) if (track.record.cid) cache.set(`${track.id}/${track.record.cid}`, track);
    const done = !room.queue.length || room.index === room.queue.length - 1 && over(room, session);
    const sent = session.mergeQueue((queue, index) => {
      const drop = Math.min(index, Math.max(0, queue.length + added.length - MAX_QUEUE_TRACKS));
      const kept = queue.slice(drop);
      // someone else may have started the next song by now
      return done && index >= queue.length - 1 ? { queue: [...kept, ...added], index: kept.length, playing: true } : { queue: [...kept, ...added], index: index - drop };
    });
    return { outcome: !sent ? 'offline' : done ? 'playing' : 'added', count: added.length };
  }

  /** Skips to songs that were added: they go right after the one that's on, and everything else stays in line behind them. */
  function playAdded(tracks: Track[]) {
    if (!active || !session) return false;
    const refs = tracks.flatMap(track => jamTrack(track) ?? []);
    const wanted = new Set(refs.map(ref => ref.uri));
    return session.mergeQueue((queue, index) => {
      const now = queue[index];
      const next = queue.slice(index + 1);
      const mine = next.filter(item => wanted.has(item.uri));
      // on already, or taken out by someone
      if (!mine.length) return { queue, index, ...(now && wanted.has(now.uri) ? { playing: true } : {}) };
      return { queue: [...queue.slice(0, index + 1), ...mine, ...next.filter(item => !wanted.has(item.uri))], index: index + 1, playing: true };
    });
  }

  function references(tracks: Track[]) {
    const refs = tracks.flatMap(track => {
      const ref = jamTrack(track);
      return ref ? [ref] : [];
    });
    if (refs.length === tracks.length) return refs;
    update({ error: 'this track is not ready for the jam' });
    return undefined;
  }

  /** What keeps this account from adding songs; every song in a jam with records has one, saying who added it. */
  function needs(state: JamState): JamNeed | undefined {
    openRecords(state);
    const version = state.recordsVersion ?? undefined;
    return version === undefined ? undefined : version !== JAM_RECORDS_VERSION ? 'update' : records ? undefined : 'permission';
  }

  /** Songs this account is adding, each with its record; undefined when it can't. An edit the room can't take now leaves no records behind. */
  function recorded(refs: JamTrack[]): JamTrack[] | undefined {
    const state = session?.state;
    if (!refs.length || !state || state.recordsVersion == null) return refs;
    const missing = needs(state);
    if (missing) { update({ needs: missing, error: JAM_NEEDS[missing].words }); return undefined; }
    return session!.takes() ? records!.add(refs) : refs;
  }

  function openRecords(state: JamState) {
    if (!active || arrived || state.recordsVersion !== JAM_RECORDS_VERSION) return;
    records ??= options.records(active);
    if (records) { arrived = true; records.arrive(); }
  }

  /** The songs a jam starts with are its host's to record. Asked again on a retry, a song keeps the record it got. */
  function starting(room: { host: string; key: string }) {
    const given = new Map<string, string | undefined>();
    return (initial: InitialJam): InitialJam => {
      if (initial.recordsVersion === undefined) return initial;
      records ??= options.records(room);
      if (!records) throw new PlainError(JAM_NEEDS.permission.words);
      for (const item of records.add(initial.queue.filter((item, at, all) => !given.has(item.uri) && all.findIndex(other => other.uri === item.uri) === at))) given.set(item.uri, item.key);
      return { ...initial, queue: initial.queue.map(item => ({ ...item, key: given.get(item.uri) })) };
    };
  }

  function playNext(tracks: Track[]) {
    if (!active) return false;
    const refs = references(tracks);
    const added = refs && recorded(refs);
    if (added?.length) session?.insertNext(added);
    return true;
  }

  function editQueue(edit: JamQueueEdit) {
    if (!active) return false;
    session?.editQueue(edit);
    return true;
  }

  function setPlaying(desired: boolean, expected?: JamState) {
    if (!active) return false;
    const current = session?.state;
    if (expected && current && (expected.epoch !== current.epoch || expected.occurrence !== current.occurrence || expected.revision !== current.revision && desired !== current.playing)) {
      update({ error: 'the jam changed. try that action again.' });
      return true;
    }
    if (active.phase !== 'connected' || !session?.takes()) return command({ action: desired ? 'play' : 'pause' }, expected);
    intend(desired);
    update({ error: undefined });
    // play after a song has run out goes on to the next one, or starts the last one over
    if (desired && current && over(current, session)) return command({ action: 'selectTrack', index: current.index + 1 < current.queue.length ? current.index + 1 : current.index, playing: true }, current);
    if (target().ready && target().current?.id === active.state?.queue[active.state.index]?.id) {
      try {
        if (desired) {
          // the jam went on without this device: catch up first, in the tap itself, or a browser won't play
          const { ahead } = aim(session.state!, session);
          if (misplaced(ahead)) void jump(ahead).catch(() => undefined);
          target().play();
        } else target().pause();
      } catch { update({ error: 'tap play to listen to this jam' }); }
    }
    return command({ action: desired ? 'play' : 'pause' }, expected);
  }

  function toggle() {
    if (!active) return false;
    return setPlaying(optimisticPlaying === undefined ? !active.state?.playing || !target().playing() : !optimisticPlaying);
  }

  function observe() {
    const media = target();
    const connection = session;
    const state = connection?.state;
    if (!connection || !state) return;
    if (!state.playing || !media.ready || media.buffering || !media.playing() || active?.pendingSeekMs !== undefined || optimisticPlaying === false
      || occurrence !== `${state.epoch}/${state.occurrence}`) { follower.unsettle(); return; }
    const { room } = aim(state, connection);
    // the host is about to move on: nothing left to catch up with
    if (room > (state.queue[state.index]?.durationMs ?? 0) / 1000 - 1) return;
    if (!follower.judge(media.position(), room, performance.now())) return;
    synchronize(state, true, connection);
  }

  /**
   * The song is over here. The host's device moves the jam on; when it doesn't, because it's asleep or gone, whoever is still
   * listening does. The jam's service takes the first to ask.
   */
  function ended() {
    const connection = session, state = connection?.state;
    if (!connection || !state) return;
    const goOn = () => {
      const now = connection.state;
      if (connection !== session || !now?.playing || now.epoch !== state.epoch || now.occurrence !== state.occurrence) return;
      connection.command(now.index + 1 < now.queue.length ? { action: 'selectTrack', index: now.index + 1 } : { action: 'pause' }, now);
    };
    if (active?.canSeek) { goOn(); return; }
    const left = (state.queue[state.index]?.durationMs ?? 0) - jamPosition(state, connection.clock.serverNow());
    setTimeout(goOn, left + 1_500);
  }

  function setAccount(did: string | null) {
    if (previousAccount === did) return;
    previousAccount = did;
    if (session) leave(false);
    cache.clear();
    fetching.clear();
  }

  function close() {
    disconnect(false);
    saved = undefined;
    cache.clear();
    fetching.clear();
  }

  return { join, leave, command, pickLook, add, playAdded, editQueue, playNext, toggle, setPlaying, active: () => !!active,
    state: () => active?.state, needs: () => session?.state && needs(session.state), observe, ended, setAccount, close };
}
