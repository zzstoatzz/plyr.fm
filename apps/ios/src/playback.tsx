import { PlainError, sayFailure } from '@plyr/next-core/plain-error';
import { isGatedTrack } from '@plyr/next-core/gated-warm';
import { useBlockedQueue } from './moderation/blocked-queue';
import { recordPlayback, tracePlayback, urlHost } from '@plyr/next-core/playback-diagnostics';
import { LoadingWatchdog } from './loading-watchdog';
import { afterSilence, SILENT_MS } from './silent-start';
import { StoppedSound } from './stopped-sound';
import { artistName } from '@plyr/next-core/artist-name';
import { trackArtwork } from '@plyr/next-core/artwork';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState, Platform } from 'react-native';
import { useAudioPlayerStatus } from 'expo-audio';
import { useOutputPlayer } from './audio-output';
import type { Playback, Track } from '@plyr/next-core/api';
import { restoreAuth, useAuth } from './auth';
import { getAuth } from './auth-state';
import { SITE_URL } from './config';
import { isPrivateTrack, playsWith } from '@plyr/next-core/track-access';
import { subscribeCatalogChanges } from '@plyr/next-core/catalog/changes';
import { listedCopy, madePublic, notThere } from '@plyr/next-core/moved-track';
import { editPrivateQueue, withoutPrivateTrack } from '@plyr/next-core/publishing/private-music';
import { privateLibrary } from './publishing/private-config';
import { blobUrl } from '@plyr/next-core/identity';
import { gatedAudioSource, gatedAudioUrl, recordGatedAnswer, refusedWhileDownloading, releaseGatedAudioUrl, tookPreload } from './gated-audio';
import { JAM_NEEDS } from '@plyr/next-core/jam-records';
import { useJamPlayback } from './use-jam-playback';
import { usePersonalQueue } from './use-personal-queue';
import { usePlayerAccounting } from './use-player-accounting';
import { useRemoteTrackControls } from './use-remote-track-controls';
import { lockScreenMetadata } from './remote-track-controls';
import { toast } from './toast';
import { jamAddedWords } from '@plyr/next-core/jam-words';
import { api } from './api-client';
import { NSID } from './auth-config';
import { privatePds } from './publishing/private-pds';
import { playbackFor, useWarmUpcoming } from './playback-lookup';
import { FailureReports, reportPlaybackProblem, reportSlowGatedStart, sendKeptProblems, STILL_PREPARING, useStallReports } from './playback-problem-report';
import { ListenBlocked } from '@plyr/next-core/listen-blocked';
import { readyPlayback } from '@plyr/next-core/playback-ready';
import { PickUp } from '@plyr/next-core/pick-up';
import { streamUrl } from '@plyr/next-core/stream-url';
import { canShuffle, queueChunks } from '@plyr/next-core/queue-state';
import { jamRoomPath } from '@plyr/next-core/site-paths';
import { PlaybackScope, type PlaybackSource } from './playback-context';

const jamName = (jam: { host: string; key: string }) => jam.host + '~' + jam.key;
const viewQueue = { label: 'view queue', href: '/queue' } as const;

/** Waits before asking again for audio that didn't come, about 40 s in all: a dropped connection refuses it at once. */
const LOAD_AGAIN_MS = [1_000, 2_000, 3_000, 5_000, 8_000, 10_000, 10_000];
const MEDIA_FAILED = ['audio changed while loading', 'audio took too long to load'];

export function PlaybackProvider({ children, playThrough, keepPlaying, hiddenTags, volume }: {
  children: ReactNode; playThrough: boolean; keepPlaying: boolean; hiddenTags: readonly string[]; volume: number;
}) {
  const auth = useAuth();
  const player = useOutputPlayer(250);
  const emittedStatus = useAudioPlayerStatus(player);
  const accounting = usePlayerAccounting(player);
  const [queue, setQueue] = useState<Track[]>([]);
  const [index, setIndex] = useState(-1);
  const privateQueue = useRef({ queue, index });
  privateQueue.current = { queue, index };
  const [privatePlayback, setPrivatePlayback] = useState(false);
  const privateMode = useRef(false);
  // an entry of the main queue that is only you now plays in private mode; the queue goes on once it's over
  const visiting = useRef(false);
  function privateOutput(value: boolean, visit = false) { privateMode.current = value; visiting.current = visit; setPrivatePlayback(value); }
  const [resolving, setResolving] = useState(false);
  const [starting, setStarting] = useState<number | null>(null);
  // `starting` holds the loading state from a source being ready until its audio is heard, so play never shows in between.
  const loading = resolving || starting !== null;
  const startupOver = useRef(0), handoff = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [ready, showReady] = useState(false);
  // the screen hears that the audio is ready a moment after it is, and a drag in between must still move it
  const readyNow = useRef(false);
  function setReady(value: boolean) { readyNow.current = value; showReady(value); }
  const [lockScreenSuspended, setLockScreenSuspended] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [repeat, setRepeat] = useState<'off' | 'all' | 'one'>('off');
  const settings = useRef({ repeat, volume });
  settings.current = { repeat, volume };
  const sourceEvents = useRef<{ remove(): void } | null>(null);
  const sequence = useRef(0);
  const seekRequest = useRef(0);
  // A seek shows its target until the audio is heard there (`landed` is where it did). The account queue's model holds the
  // target of a seek that sounds elsewhere, or before the audio is ready.
  const [pendingSeek, setPendingSeek] = useState<{ source: number; seconds: number; landed?: number } | null>(null);
  const objectUrl = useRef<string | null>(null);
  const current = queue[index];
  useStallReports(current, emittedStatus.playing);
  // a failure the listener sees is reported once, whichever path gave up (load and player errors report in `load`)
  const failures = useRef(new FailureReports()).current, fail = (stage: 'startup' | 'seek' | 'queue', message: string) => { setError(message); failures.report(privateQueue.current.queue[privateQueue.current.index], stage, message, sequence.current); };
  // a player waiting for audio that isn't coming says nothing when it's paused, so its last word would show as playing
  const lastWord = useRef(emittedStatus), [hushed, setHushed] = useState<typeof emittedStatus>();
  lastWord.current = emittedStatus;
  const heard = emittedStatus === hushed ? { ...emittedStatus, playing: false } : emittedStatus;
  const status = ready ? heard : { ...emittedStatus, playing: false, isLoaded: false, didJustFinish: false,
    currentTime: 0, duration: current?.metadata.duration_seconds ?? 0, isBuffering: resolving, error: null };
  useEffect(() => {
    if (!pendingSeek) return;
    const landed = pendingSeek.landed;
    // Only a status from after the landing may replace the preview; an earlier one still reads the old position.
    if (pendingSeek.source !== sequence.current || status.error || landed !== undefined && !status.isBuffering &&
      status.currentTime >= landed - 0.05 && status.currentTime < landed + 1.5) setPendingSeek(null);
  }, [pendingSeek, status.currentTime, status.isBuffering, status.error, current]);
  useEffect(() => {
    if (!pendingSeek || !ready) return;
    // Failsafe: a status that skips the landing window (a lock-screen scrub, a long stall) must not freeze the preview.
    const timer = setTimeout(() => setPendingSeek(pending => pending === pendingSeek ? null : pending), 4_000);
    return () => clearTimeout(timer);
  }, [pendingSeek, ready]);
  const jam = useJamPlayback({
    queue, index, current, ready, buffering: status.isBuffering, observedPosition: status.currentTime,
    position: () => player.currentTime,
    playing: () => player.playing,
    load: (tracks, at) => privateMode.current ? Promise.resolve(false) : load(tracks, at, false),
    loaded: waitForMedia,
    seek: seconds => privateMode.current ? Promise.resolve() : seekTo(seconds),
    play: () => { if (!privateMode.current) startAudio(); },
    pause: () => { if (!privateMode.current) stopAudio(); },
    setQueue: (tracks, at) => { if (privateMode.current) return; setQueue(previous => previous.length === tracks.length && previous.every((track, index) => track === tracks[index]) ? previous : tracks); setIndex(at); },
    clear: () => { if (privateMode.current) return; accounting.stop(); sourceEvents.current?.remove(); sequence.current++; player.pause(); player.replace(null); if (objectUrl.current) releaseGatedAudioUrl(objectUrl.current); objectUrl.current = null; setQueue([]); setIndex(-1); setReady(false); setResolving(false); setStarting(null); setError(null); }
  }, auth.did, () => { leaveJam(); toast.info('the jam has ended'); });

  // a song whose audio broke off partway, and where
  const pickUp = useRef(new PickUp()).current, broken = useRef<{ seconds: number; request: number } | null>(null);

  // a jam left or waved off here, not offered again until the app restarts
  const [pastJam, setPastJam] = useState('');

  const personal = usePersonalQueue({
    current, ready, duration: () => player.duration, listen: accounting.listen, carry: accounting.carry,
    // a song waiting for its connection still counts as playing, at the place it broke off
    position: () => broken.current && pickUp.active ? broken.current.seconds : player.currentTime, playing: () => player.playing || pickUp.active,
    load: (tracks, at) => privateMode.current ? Promise.resolve(false) : load(tracks, at, false), loaded: waitForMedia, prepare,
    seek: seconds => privateMode.current ? Promise.resolve() : seekShown(seconds), play: () => { if (!privateMode.current) startAudio(); }, pause: () => { if (!privateMode.current) stopAudio(); },
    setQueue: (tracks, at) => { if (privateMode.current) return; setQueue(previous => previous.length === tracks.length && previous.every((track, index) => track === tracks[index]) ? previous : tracks); setIndex(at); },
    get suspended() { return !!jam.jam || privateMode.current; }, visit, endVisit: () => { if (visiting.current) leavePrivate(); }, repeat, keepPlaying, setRepeat, error: message => fail('queue', message),
  }, hiddenTags);

  const audioIntent = useRef(0), wantsAudio = useRef(false);
  // the load given up on without a sound: its player is stuck and nothing listens to it any more, so play loads it again
  const silent = useRef(-1);
  /** What the player itself says when a song was asked for and nothing is heard, for the report. */
  function noteSilence(event: string) {
    const { timeControlStatus, reasonForWaitingToPlay, isBuffering } = player.currentStatus;
    recordPlayback(event, { request: sequence.current, app: AppState.currentState, player: timeControlStatus, waitingFor: reasonForWaitingToPlay, buffering: isBuffering, loaded: player.isLoaded, position: player.currentTime });
  }
  function startAudio() {
    wantsAudio.current = true; setHushed(undefined);
    audioIntent.current++; clearTimeout(handoff.current);
    if (silent.current === sequence.current && current) { silent.current = -1; void reload(queue, index, sequence.current, player.currentTime); return; }
    if (player.isLoaded && !player.playing) {
      const source = sequence.current, intent = audioIntent.current;
      setStarting(source);
      recordPlayback('asked to play', { request: source, app: AppState.currentState });
      setTimeout(() => { if (source === sequence.current && intent === audioIntent.current && !player.playing && startupOver.current !== source) noteSilence('no sound yet'); }, 2_000);
    }
    // a finished player stays at its end and play does nothing there, so play starts the track over
    if (player.isLoaded && player.duration > 0 && player.currentTime >= player.duration - 0.25) { const source = sequence.current, intent = audioIntent.current; void accounting.seekTo(0).then(() => { if (source === sequence.current && intent === audioIntent.current) player.play(); }); return; }
    player.play();
  }
  function stopAudio() { wantsAudio.current = false; pickUp.stop(); audioIntent.current++; clearTimeout(handoff.current); setStarting(null); player.pause(); setHushed(lastWord.current); }
  const sought = useRef<{ source: number; seconds: number } | null>(null);
  function seekTo(seconds: number) { sought.current = { source: sequence.current, seconds }; return accounting.seekTo(seconds); }
  /** A seek the account queue asks for: the next status can still read the start of the track, so the target shows until the audio is there. */
  async function seekShown(seconds: number) {
    const source = sequence.current;
    setPendingSeek({ source, seconds });
    try { await seekTo(seconds); landSeek(source, seconds); }
    catch (cause) { setPendingSeek(pending => pending?.source === source && pending.seconds === seconds ? null : pending); throw cause; }
  }
  async function waitForMedia() {
    if (player.isLoaded) return;
    const request = sequence.current;
    await new Promise<void>((resolve, reject) => {
      const listener = player.addListener('playbackStatusUpdate', event => {
        if (request !== sequence.current || event.error) { clearTimeout(timer); listener.remove(); reject(new Error(MEDIA_FAILED[0])); }
        else if (event.isLoaded) { clearTimeout(timer); listener.remove(); resolve(); }
      });
      const timer = setTimeout(() => { listener.remove(); reject(new Error(MEDIA_FAILED[1])); }, 15_000);
    });
  }

  useEffect(() => {
    return () => {
      sequence.current++;
      sourceEvents.current?.remove();
      if (objectUrl.current) releaseGatedAudioUrl(objectUrl.current);
    };
  }, []);
  const previousAccount = useRef(auth.did);
  const previousRpc = useRef(auth.rpc);
  useEffect(() => {
    const changedSession = previousRpc.current !== auth.rpc;
    previousRpc.current = auth.rpc;
    if (previousAccount.current === auth.did && (!privateMode.current || !changedSession)) return;
    const previous = previousAccount.current;
    previousAccount.current = auth.did;
    if (!previous && auth.did) return;
    privateOutput(false);
    accounting.stop();
    sourceEvents.current?.remove();
    sequence.current++;
    player.pause();
    player.replace(null);
    if (objectUrl.current) releaseGatedAudioUrl(objectUrl.current);
    objectUrl.current = null;
    setQueue([]);
    setIndex(-1);
    setRepeat('off');
    setReady(false);
    setResolving(false);
    setStarting(null);
    setError(null);
  }, [auth.did, auth.rpc, player]);
  // Sound heard before starts again in a moment. The status says when, and the timer covers one that never does.
  useEffect(() => {
    if (starting === null || startupOver.current !== starting) return;
    if (emittedStatus.playing) { setStarting(null); return; }
    const timer = setTimeout(() => setStarting(null), 1_000);
    return () => clearTimeout(timer);
  }, [starting, emittedStatus.playing]);
  useEffect(() => { player.volume = volume; }, [player, volume]);
  useEffect(() => {
    const change = AppState.addEventListener('change', state => recordPlayback('app', { state }));
    return () => change.remove();
  }, []);
  useEffect(() => { player.loop = !jam.jam && repeat === 'one'; }, [player, repeat, !!jam.jam]);

  // the audio in the player: which load put it there, and whether it waits unheard for the device that plays it now
  const source = useRef<{ request: number; track: Track; playback?: Playback; loaded: boolean; waiting: boolean } | null>(null);
  const aiming = useRef(false);
  const holds = (track: Track) => { const held = source.current; return held?.request === sequence.current && held.track.record.uri === track.record.uri ? held : null; };
  /** Has the audio another device is playing loaded here and at its place, without a sound or a sign of it, so "listen here" is quick. */
  async function prepare(tracks: Track[], at: number, seconds: number) {
    const track = tracks[at];
    // a gated track's file comes whole from its artist's host every time: only a press asks for that
    if (!track || privateMode.current || AppState.currentState !== 'active' || isPrivateTrack(track) || isGatedTrack(track)) return;
    try {
      let held = holds(track);
      if (!held) {
        const request = ++sequence.current;
        accounting.stop();
        sourceEvents.current?.remove();
        player.pause();
        setReady(false); setResolving(false); setPreparing(false); setStarting(null);
        source.current = held = { request, track, loaded: false, waiting: false };
        held.playback = await playbackFor(track).lookup;
        const { status, delivery } = held.playback.availability;
        if (request !== sequence.current || status !== 'available' || !delivery?.url) return;
        player.replace({ uri: streamUrl(delivery.url), headers: { Referer: `${SITE_URL}/` } });
        if (objectUrl.current) releaseGatedAudioUrl(objectUrl.current);
        objectUrl.current = null;
        await waitForMedia();
        held.loaded = true;
      }
      if (holds(track) !== held || !held.loaded || !player.isLoaded) return;
      held.waiting = true;
      if (aiming.current || Math.abs(player.currentTime - seconds) < 0.25) return;
      aiming.current = true;
      await accounting.seekTo(seconds).finally(() => { aiming.current = false; });
    } catch { /* a press loads it the usual way and says what's wrong */ }
  }

  /** `quiet` leaves a failure that may pass unsaid, and answers 'failed'. */
  async function load(tracks: Track[], at: number, start?: boolean, retry?: boolean): Promise<boolean | 'gone'>;
  async function load(tracks: Track[], at: number, start: boolean, retry: boolean, quiet: boolean): Promise<boolean | 'gone' | 'failed'>;
  async function load(tracks: Track[], at: number, start = true, retry = false, quiet = false): Promise<boolean | 'gone' | 'failed'> {
    const track = tracks[at];
    if (!track) return false;
    const privateTrack = isPrivateTrack(track);
    if (privateTrack !== privateMode.current || tracks.some(item => isPrivateTrack(item) !== privateTrack)) return false;
    if (privateTrack && !privateLibrary.ownsPrivateTrack(track, auth.did)) return false;
    const held = holds(track), waiting = !retry && held?.waiting && player.isLoaded ? held.playback : undefined;
    // a place asked for while it loaded still holds when it has to load again
    if (retry && sought.current?.source === sequence.current) sought.current = { ...sought.current, source: sequence.current + 1 };
    const request = ++sequence.current;
    const startedAt = Date.now();
    if (!privateTrack) console.info("[playback] load", { request, track: track.id, start });
    recordPlayback("load", { request, track: privateTrack ? "private" : track.id, start, signedIn: !!auth.did });
    accounting.stop();
    sourceEvents.current?.remove();
    player.pause();
    setQueue(tracks);
    setIndex(at);
    setReady(false);
    setResolving(true);
    setLockScreenSuspended(false);
    setStarting(null);
    setError(null);
    setPreparing(false);
    let audio: { url?: string; media?: string } = {}, preloaded = false, early = !!waiting, again = false, attached = false;
    if (start && !retry) wantsAudio.current = true;
    try {
      // a track published moments ago may still be copying to the streaming origin
      const lookup = () => { if (request !== sequence.current) throw new Error('superseded'); const asked = playbackFor(track); early = asked.early && !retry; return asked.lookup; };
      const playback = privateTrack ? { availability: { status: 'gated' as const, space: { record: track.record.uri }, delivery: undefined, artifact: undefined } }
        : waiting ?? await readyPlayback(lookup, { onPreparing: () => { if (request === sequence.current) setPreparing(true); } });
      if (request !== sequence.current) return false;
      const { status: availability, space, delivery, artifact } = playback.availability;
      if (!privateTrack) console.info("[playback] availability", { request, track: track.id, availability, delivery: !!delivery, artifact: !!artifact, elapsedMs: Date.now() - startedAt });
      recordPlayback("availability", { request, availability, host: urlHost(delivery?.url), media: delivery?.media_type ?? artifact?.media_type, elapsedMs: Date.now() - startedAt });
      audio = { url: delivery?.url, media: delivery?.media_type ?? artifact?.media_type }; if (!privateTrack) failures.audio(track, audio);
      let url: string;
      if (availability === 'gated' && space) {
        // a play pressed while the saved sign-in is still coming back waits for it, instead of failing as signed out
        if (!getAuth().ready) await restoreAuth();
        if (request !== sequence.current) return false;
        url = await gatedAudioUrl(space.record, getAuth(), () => { if (request !== sequence.current) throw new Error('superseded'); watchdog.moving(); }); preloaded = tookPreload(url);
        recordPlayback("gated", { request, elapsedMs: Date.now() - startedAt });
      } else if (availability === 'available' && delivery?.url) {
        url = streamUrl(delivery.url);
      } else if (availability === 'available' && artifact?.cid && Platform.OS !== 'ios') {
        // AVPlayer refuses a PDS getBlob that ignores Range, so iOS plays only delivery URLs
        url = await blobUrl(track.artist.did, artifact.cid);
      } else if (availability === 'damaged') {
        throw new ListenBlocked('damaged');
      } else {
        throw new PlainError(availability === 'preparing' ? STILL_PREPARING : 'audio unavailable');
      }
      if (request !== sequence.current || privateTrack && (getAuth().rpc !== auth.rpc || getAuth().did !== auth.did)) {
        if (availability === 'gated') releaseGatedAudioUrl(url);
        return false;
      }
      const previousSource = objectUrl.current;
      try {
        if (!waiting) player.replace(availability === 'gated' ? gatedAudioSource(url) : { uri: url, headers: { Referer: `${SITE_URL}/` } });
        player.loop = !jam.active() && settings.current.repeat === 'one';
        player.volume = settings.current.volume;
      } catch (cause) {
        if (availability === 'gated') releaseGatedAudioUrl(url);
        throw cause;
      }
      objectUrl.current = availability === 'gated' ? url : null;
      source.current = privateTrack || availability === 'gated' ? null : { request, track, playback: playback as Playback, loaded: false, waiting: false };
      if (previousSource) releaseGatedAudioUrl(previousSource);
      if (!privateTrack) accounting.begin(track, availability === 'available');
      let settled = false, rolling = false, reported = false;
      sourceEvents.current = player.addListener('playbackStatusUpdate', (event) => {
        if (request !== sequence.current) return;
        if (event.error) {
          recordPlayback("player error", { request, error: String(event.error), elapsedMs: Date.now() - startedAt });
          again = !settled && (preloaded || early || availability === 'gated' && refusedWhileDownloading(url));
          if (!reported && !quiet && !(again && (preloaded || early))) {
            reported = true;
            const message = String(event.error), asked = availability === 'gated' ? recordGatedAnswer(url) : Promise.resolve();
            void asked.then(() => reportPlaybackProblem(track, 'player', message, audio));
          }
          if (again) {
            // while the media loads, the failed wait below loads it again
            if (attached) void reload(tracks, at, request, player.currentTime || (sought.current?.source === request ? sought.current.seconds : 0));
            return;
          }
          startupOver.current = request;
          setStarting((pending) => pending === request ? null : pending);
          setReady(false);
          if (!attached && !privateTrack) return; // the failed wait below asks where the track went before it says anything
          if (privateTrack || jam.active() || !wantsAudio.current) { setError(event.error); return; }
          if (settled || quiet) { void goOnWith(tracks, at, request, event.error); return; }
          void personal.brokeOff(player.currentTime).then(followed => { if (!followed && request === sequence.current) setError(event.error); });
        } else if (!settled && rolling && !event.playing && !event.isBuffering) { // paused outside the app before it was heard
          rolling = false; setStarting((pending) => pending === request ? null : pending);
        } else if (!settled && ((event.playing && player.currentTime > 0) || event.didJustFinish)) {
          settled = true;
          startupOver.current = request;
          if (!privateTrack) console.info('[playback] startup settled', { request, track: track.id, position: player.currentTime, finished: event.didJustFinish, elapsedMs: Date.now() - startedAt });
          recordPlayback("started", { request, elapsedMs: Date.now() - startedAt });
          if (availability === 'gated' && !privateTrack) reportSlowGatedStart(track, startedAt, audio);
          setStarting((pending) => pending === request ? null : pending);
        } else if (event.playing) rolling = true;
      });
      if (Platform.OS === 'android') {
        player.setActiveForLockScreen(true, lockScreenMetadata({
          title: track.metadata.title,
          artist: artistName(track),
          artworkUrl: trackArtwork(track)
        }), { showSeekForward: true, showSeekBackward: true });
      }
      if (!privateTrack) console.info("[playback] source attached", { request, track: track.id, elapsedMs: Date.now() - startedAt });
      recordPlayback("source attached", { request, host: urlHost(url), elapsedMs: Date.now() - startedAt });
      await waitForMedia();
      if (request !== sequence.current) return false;
      // an only-you track has no queue model to keep a drag made while it loaded
      for (let dragged = privateTrack ? sought.current : null, done: number | undefined; dragged?.source === request && dragged.seconds !== done; dragged = sought.current) {
        done = dragged.seconds;
        await seekShown(done).catch(() => setPendingSeek(null));
        if (request !== sequence.current) return false;
      }
      attached = true;
      if (source.current?.request === request) source.current.loaded = true;
      setReady(true);
      recordPlayback("media ready", { request, elapsedMs: Date.now() - startedAt });
      if (start && !wantsAudio.current) return true; // paused while it loaded
      setStarting(request);
      // A queue that loaded without starting plays or pauses next; this only covers one that never says.
      if (!start) handoff.current = setTimeout(() => setStarting(pending => pending === request ? null : pending), 8_000);
      else {
        player.play();
        // Startup holds the loading state until the player reports progress; note when that hasn't happened.
        setTimeout(() => {
          if (request === sequence.current && !settled) recordPlayback("startup stalled", { request, playing: player.playing, position: player.currentTime, elapsedMs: Date.now() - startedAt });
        }, 10_000);
      }
      return true;
    } catch (cause) {
      if ((preloaded || again) && request === sequence.current) return load(tracks, at, start, true, quiet); // a fresh download, or the whole file first
      if (!privateTrack) console.warn("[playback] load failed", { request, track: track.id, error: cause instanceof Error ? cause.name : "unknown", elapsedMs: Date.now() - startedAt });
      recordPlayback("load failed", { request, error: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause), elapsedMs: Date.now() - startedAt });
      if (quiet && request === sequence.current && !(cause instanceof PlainError || cause instanceof ListenBlocked || notThere(cause))) { setStarting(null); return 'failed'; }
      if (request === sequence.current) {
        // a player error was already reported from the status listener; a track still copying is not a fault, and a damaged file is already known
        if (!(cause instanceof Error && (cause.message === MEDIA_FAILED[0] || cause.message === STILL_PREPARING || cause instanceof ListenBlocked))) reportPlaybackProblem(track, 'load', cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause), audio);
        if (privateTrack && await playListed(track, request)) return false;
        if (request !== sequence.current) return false;
        setStarting(null);
        // audio that was there to look up and not there to load: the track may have gone in between
        const gone = !privateTrack && (notThere(cause) || cause instanceof Error && MEDIA_FAILED.includes(cause.message) && await api.track(track.id, { fresh: true }).then(() => false, notThere));
        if (request !== sequence.current) return false;
        if (gone) return 'gone';
        // whoever asked for the song still decides whether it plays, and from where
        if (!privateTrack && !jam.active() && cause instanceof Error && MEDIA_FAILED.includes(cause.message)) {
          for (const delay of LOAD_AGAIN_MS) {
            if (Date.now() - startedAt > 45_000) break; // each try can take 15 s itself
            const mine = sequence.current;
            setResolving(true); watchdog.moving();
            await new Promise(resolve => setTimeout(resolve, delay));
            if (mine !== sequence.current) return false;
            if (jam.active()) { setResolving(false); return false; }
            watchdog.moving();
            const loaded = await load(tracks, at, start && wantsAudio.current, true, true);
            if (loaded === true) sendKeptProblems();
            if (loaded !== 'failed') return loaded;
          }
        }
        setError(sayFailure(cause, 'could not play audio'));
      }
      return false;
    } finally {
      if (request === sequence.current) { setResolving(false); setPreparing(false); }
    }
  }

  /** The connection dropped partway through a song: once the audio can be had again, it goes on from where it broke off. */
  async function goOnWith(tracks: Track[], at: number, failed: number, message: string) {
    const track = tracks[at], place = { seconds: player.currentTime || (broken.current?.request === failed ? broken.current.seconds : 0), request: failed };
    let request = failed;
    const here = () => request === sequence.current && !jam.active() && !privateMode.current;
    const show = () => { if (!here()) return; watchdog.moving(); setReady(false); setResolving(true); setPendingSeek({ source: request, seconds: place.seconds }); };
    // dragged since it broke
    const placed = () => { const moved = sought.current; if (moved && moved.source === request) place.seconds = moved.seconds; };
    broken.current = place; sought.current = null;
    recordPlayback('broke off', { request, position: place.seconds });
    const heard = accounting.listen();
    // asked beside the tries: with the connection gone the answer can take half a minute
    void personal.brokeOff(place.seconds).then(followed => { if (followed && broken.current === place) pickUp.stop(); });
    const waits = setInterval(() => { if (broken.current === place && here()) watchdog.moving(); }, 5_000); // the longest wait outlasts the watchdog
    await pickUp.start(track.id, place.seconds, {
      wanted: () => here() && wantsAudio.current,
      waiting: () => { placed(); show(); },
      load: async () => {
        const loading = load(tracks, at, false, true, true);
        request = place.request = sequence.current; // `load` takes its number before it waits for anything
        show();
        const loaded = await loading;
        if (request !== sequence.current) return 'superseded';
        if (loaded === 'gone') setError('this track is unavailable');
        return loaded === true ? 'ready' : loaded === 'failed' ? 'failed' : 'said';
      },
      resume: async () => {
        placed();
        await seekTo(place.seconds);
        if (heard) accounting.carry(heard); // still the same listen
        if (here() && wantsAudio.current) { recordPlayback('picked up', { request, position: place.seconds }); startAudio(); sendKeptProblems(); }
      },
      giveUp: () => { if (here()) { setResolving(false); setPendingSeek(null); setError(message); } },
      dropped: () => {
        if (!here()) return;
        placed(); setResolving(false); setStarting(null);
        if (player.isLoaded) void seekShown(place.seconds).catch(() => {}); // paused as it came back: play goes on from there
      },
    }).finally(() => clearInterval(waits));
  }

  /** Loads again a source that failed after its caller moved on, and leaves it as the listener has it by then. */
  async function reload(tracks: Track[], at: number, failed: number, seconds: number) {
    const loaded = await load(tracks, at, false);
    if (loaded === 'gone') setError('this track is unavailable');
    if (loaded !== true) return;
    const request = sequence.current, moved = sought.current;
    if (moved && moved.source > failed) seconds = moved.seconds;
    if (seconds > 0) await seekTo(seconds);
    if (request === sequence.current && wantsAudio.current) startAudio();
  }

  const shownLoading = loading || !privatePlayback && personal.waiting;
  const watched = useRef({ resolving, starting, personal });
  watched.current = { resolving, starting, personal };
  const [watchdog] = useState(() => new LoadingWatchdog(() => {
    const { resolving, starting, personal } = watched.current;
    recordPlayback('stuck loading', { resolving, starting: starting !== null, ...personal.diagnose(), playing: player.playing, loaded: player.isLoaded });
    personal.unstick();
    silent.current = ++sequence.current;
    player.pause();
    setResolving(false);
    setStarting(null);
    setReady(false);
    fail('startup', 'playback got stuck. tap play to try again.');
  }));
  useEffect(() => { watchdog.update(shownLoading); return () => watchdog.dispose(); }, [watchdog, shownLoading]);
  const stopped = useRef(() => {});
  stopped.current = () => {
    if (privateMode.current || jam.active()) return;
    recordPlayback('sound stopped', { request: sequence.current, position: player.currentTime, playing: player.playing, buffering: player.isBuffering });
    void personal.brokeOff(player.currentTime);
  };
  const audible = ready && !privatePlayback && !jam.jam && (emittedStatus.playing || emittedStatus.isBuffering);
  useEffect(() => {
    if (!audible) return;
    const sound = new StoppedSound();
    const timer = setInterval(() => {
      const position = player.currentTime, over = player.duration > 0 && position >= player.duration - 0.25;
      // paused outside the app counts as paused too
      const sounding = wantsAudio.current && !over && player.currentStatus.timeControlStatus !== 'paused';
      if (sound.tick(Date.now(), { source: sequence.current, position, sounding })) stopped.current();
    }, 1_000);
    return () => clearInterval(timer);
  }, [audible, player]);
  useEffect(() => { recordPlayback(personal.waiting ? 'waiting on queue' : 'queue wait over'); }, [personal.waiting]);

  useEffect(() => {
    if (starting === null) return;
    const askedAt = Date.now();
    const timeout = setTimeout(() => {
      if (starting !== sequence.current) return;
      noteSilence('gave up on sound');
      const again = afterSilence({ waitedMs: Date.now() - askedAt, paused: player.currentStatus.timeControlStatus === 'paused' }) === 'again';
      silent.current = starting;
      player.pause();
      setStarting(null);
      if (!privateMode.current) console.warn('[playback] startup timeout', { request: starting, track: current?.id, loaded: player.isLoaded, position: player.currentTime });
      setReady(false);
      const message = 'playback took too long to start';
      // pressed play on a song whose sound ran out partway: the player waits for the connection longer than this does
      const partway = player.currentTime > 0 || broken.current?.request === starting;
      if ((partway || again) && !privateMode.current && !jam.active() && wantsAudio.current && current) {
        failures.report(current, 'startup', message, starting);
        void goOnWith(queue, index, starting, message);
        return;
      }
      fail('startup', message);
    }, SILENT_MS);
    return () => clearTimeout(timeout);
  }, [current?.id, player, starting]);

  /** A press that should make sound here, for the speed log. */
  const pressed = (by: 'play' | 'resume' | 'pause' | 'next' | 'previous' | 'queue') => { if (!jam.active() && (privateMode.current || !personal.elsewhere)) tracePlayback('press', { by }); };

  /** In a jam this account can't add to yet: says what it needs, and the jam's page has the button for it. */
  function listensOnly() {
    const need = jam.needs();
    if (need && jam.jam) toast.info(JAM_NEEDS[need].words, 6000, { label: 'open the jam', href: jamRoomPath(jam.jam.host, jam.jam.key) });
    return !!need;
  }

  /** Puts songs in line for everyone in the jam, and says so with a way to skip to them. */
  function addToJam(tracks: Track[]) {
    if (listensOnly()) return;
    const added = jam.add(tracks);
    if (!added) return;
    const { words, good, playNow } = jamAddedWords(added.outcome, added.count);
    toast.add(words, good ? 'success' : 'info', playNow ? 5000 : 4000, playNow ? { label: 'play now', run: () => { jam.playAdded(tracks); } } : undefined, 'jam add');
  }

  function play(track: Track, collection?: Track[], label?: string) {
    // a jam is everyone's: a press puts the song in line and never cuts off the one that's on
    if (jam.active()) { addToJam([track]); return; }
    pressed('play');
    const { tracks, at } = playsWith(track, playThrough ? collection : undefined);
    if (isPrivateTrack(track)) {
      if (!auth.did || track.artist.did !== auth.did) return;
      personal.suspend();
      privateOutput(true);
      void load(tracks, at);
      return;
    }
    privateOutput(false);
    personal.play(track, tracks, tracks.length > 1 ? label ?? 'your list' : undefined);
  }

  function visit(track: Track, seconds: number) {
    if (privateMode.current || jam.active() || !privateLibrary.ownsPrivateTrack(track, auth.did)) return;
    personal.suspend();
    privateOutput(true, true);
    void load([track], 0);
    if (seconds > 0) { sought.current = { source: sequence.current, seconds }; setPendingSeek({ source: sequence.current, seconds }); }
  }
  function leavePrivate() {
    stopAudio();
    setReady(false);
    privateOutput(false);
    personal.restore();
  }
  /** Back from a track the main queue waited for. */
  function goOn(step: 1 | -1) {
    leavePrivate();
    void personal.goOn(step);
  }
  /** An only-you track that wouldn't load may be public by now: the main queue plays it then. */
  async function playListed(track: Track, request: number) {
    const listed = await listedCopy(track.id, auth.did, NSID.track, id => api.track(id, { fresh: true })).catch(() => undefined);
    if (!listed || request !== sequence.current || !privateMode.current || getAuth().rpc !== auth.rpc) return false;
    leavePrivate();
    void personal.playAmong(listed);
    return true;
  }
  /** The only-you track playing here was made public: the main queue takes it over where it is. */
  async function followPrivate() {
    const { queue, index } = privateQueue.current, track = queue[index], request = sequence.current;
    if (!privateMode.current || !track) return;
    const listed = await madePublic(track, auth.did, NSID.track, { hidden: rkey => privatePds(auth).track(rkey), listed: id => api.track(id, { fresh: true }) }).catch(() => undefined);
    const playing = player.playing || wantsAudio.current;
    // paused with no main queue to wait in, it stays as it is until it's played
    if (!listed || request !== sequence.current || !privateMode.current || getAuth().rpc !== auth.rpc || !playing && !personal.state.entries.length) return;
    const position = player.currentTime;
    leavePrivate();
    void personal.playAmong(listed, { position, playing });
  }
  const follow = useRef(followPrivate);
  follow.current = followPrivate;
  useEffect(() => auth.did ? subscribeCatalogChanges(auth.did, () => void follow.current()) : undefined, [auth.did]);

  async function next(explicit = true) {
    if (privateMode.current) {
      if (visiting.current && index + 1 >= queue.length) { goOn(1); return; }
      if (index + 1 < queue.length) await load(queue, index + 1);
      else if (repeat === 'all' && queue.length) await load(queue, 0);
      else player.pause();
      return;
    }
    if (jam.active()) {
      const room = jam.state();
      if (room && room.index + 1 < room.queue.length) jam.command({ action: 'selectTrack', index: room.index + 1 });
      else jam.command({ action: 'pause' });
      return;
    }
    await personal.next(explicit);
  }

  function leaveJam(restore = true) {
    if (jam.jam) setPastJam(jamName(jam.jam));
    jam.leave(false);
    if (restore) personal.restore();
  }

  const pauseAtEnd = useRef<string | null>(null);
  useEffect(() => {
    if (ready && status.didJustFinish && pauseAtEnd.current === current?.id && !jam.active()) { pauseAtEnd.current = null; setPlaying(false); seek(0); return; }
    if (ready && status.didJustFinish && jam.active()) { jam.ended(); return; }
    // when nothing follows, rewind: a finished player ignores play, and the lock screen's play goes straight to it
    if (ready && status.didJustFinish && repeat !== 'one') { const source = sequence.current; void next(false).then(() => { if (source === sequence.current && !player.playing && player.duration > 0 && player.currentTime >= player.duration - 0.25) void accounting.seekTo(0); }); }
    // Audio status is the trigger. Queue edits must not replay a finish event.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status.didJustFinish]);

  function setPlaying(playing: boolean) {
    pressed(playing ? 'resume' : 'pause');
    if (playing) setLockScreenSuspended(false);
    if (!privateMode.current && jam.setPlaying(playing, jam.jam?.state)) return;
    // another open device holds the sound: play and pause steer it, and "listen here" brings it over
    if (!privateMode.current && personal.elsewhere && personal.steer(playing ? 'play' : 'pause')) return;
    if (!playing) { if (!privateMode.current) personal.checkpoint(); stopAudio(); }
    if (!privateMode.current && personal.command({ action: playing ? 'play' : 'pause' })) return;
    if (loading || !current) return;
    if (!privateMode.current && playing && !ready && personal.resume()) return;
    // paused or given up on while its connection was gone: from the place it broke off
    if (playing && !ready && broken.current?.request === sequence.current) { wantsAudio.current = true; void reload(queue, index, sequence.current, broken.current.seconds); }
    else if (playing && (!ready || status.error || error)) void load(queue, index);
    else if (playing && !player.playing) startAudio();
  }

  function toggle() {
    if (!privateMode.current && jam.toggle()) return;
    setPlaying(!privateMode.current && personal.elsewhere ? !personal.elsewhere.playing : !(player.playing || shownLoading));
  }

  function landSeek(source: number, target: number) {
    const landed = player.currentTime;
    // A seek another seek interrupted resolves mid-flight; trust only a landing near the target and let the failsafe clear the rest.
    if (Math.abs(landed - target) > 1) return;
    setPendingSeek(pending => pending?.source === source && pending.seconds === target ? { ...pending, landed } : pending);
  }

  function seek(seconds: number) {
    if (!Number.isFinite(seconds)) return;
    // until this track's audio is here, the player still has the length of the one before
    const duration = !privateMode.current && !jam.active() && personal.remote ? personal.duration() : readyNow.current ? player.duration : current?.metadata.duration_seconds;
    const target = Math.max(0, Math.min(duration || seconds, seconds));
    if (privateMode.current) {
      if (!readyNow.current) {
        // nothing to move yet: the track starts here once its audio has loaded
        if (resolving) { sought.current = { source: sequence.current, seconds: target }; setPendingSeek({ source: sequence.current, seconds: target }); }
        return;
      }
      const request = ++seekRequest.current;
      const source = sequence.current;
      setPendingSeek({ source, seconds: target });
      void accounting.seekTo(target).then(() => { if (source === sequence.current && request === seekRequest.current) landSeek(source, target); }).catch(() => {
        if (request === seekRequest.current) setPendingSeek(null);
        fail('seek', 'could not seek audio');
      });
      return;
    }
    if (jam.command({ action: 'seek', positionMs: Math.round(target * 1000) })) return;
    sought.current = { source: sequence.current, seconds: target };
    if (personal.remote) {
      const request = ++seekRequest.current;
      const source = sequence.current;
      if (!personal.seeksHere() || !readyNow.current) setPendingSeek(null);
      else {
        setPendingSeek({ source, seconds: target });
        void accounting.seekTo(target).then(() => {
          if (source !== sequence.current) return;
          personal.checkpoint(target);
          if (request === seekRequest.current) landSeek(source, target);
        }).catch(() => {
          if (request === seekRequest.current) setPendingSeek(null);
          fail('seek', 'could not seek audio');
        });
      }
      personal.command({ action: 'seek', positionMs: Math.round(target * 1000) });
      return;
    }
    if (!readyNow.current) { personal.defer(target); return; }
    const request = ++seekRequest.current;
    const source = sequence.current;
    setPendingSeek({ source, seconds: target });
    void accounting.seekTo(target).then(() => {
      if (source !== sequence.current || request !== seekRequest.current) return;
      personal.checkpoint(target);
      landSeek(source, target);
    }).catch(cause => {
      if (request !== seekRequest.current || source !== sequence.current) return;
      setPendingSeek(null);
      fail('seek', sayFailure(cause, 'could not seek audio'));
    });
  }

  const jamElsewhere = !privatePlayback && !jam.jam && personal.jam && jamName(personal.jam) !== pastJam ? personal.jam : undefined;
  const remoteOutput = !privatePlayback && !jam.jam && !!personal.remote && !personal.ownsOutput();
  const shared = !privatePlayback && !jam.jam;
  const personalOutput = shared && personal.remote?.personal && !personal.remote.personal.disconnected ? personal.remote.personal.output?.clientId : undefined;
  const elsewhereFields = {
    elsewhere: shared ? personal.elsewhere : undefined,
    devices: shared ? personal.devices : [],
    clientId: personal.clientId,
    holder: personalOutput,
    playingAnywhere: shared && personal.elsewhere ? personal.elsewhere.playing : !remoteOutput && status.playing,
    listenHere: () => { if (!privateMode.current) personal.transfer(); },
    playOn: (clientId: string) => { if (!privateMode.current && clientId !== personalOutput) personal.transfer(clientId === personal.clientId ? undefined : clientId); },
  };
  const presentationStatus = remoteOutput ? { ...status, playing: false, isLoaded: false, isBuffering: false, didJustFinish: false,
    currentTime: personal.position(), duration: personal.duration(), error: null } : shared && personal.remote ? { ...status, duration: personal.duration() } : status;
  useEffect(() => { if (remoteOutput) setError(null); }, [personal.remote?.personal?.output?.clientId, current?.id]);
  const accountVisible = (previousAccount.current === null || previousAccount.current === auth.did) && (!privatePlayback || previousRpc.current === auth.rpc);
  /** a jam's, or one that stays on this device: it has no pieces */
  const ownQueue = privatePlayback || !!jam.jam || !accountVisible;
  const chunks = useMemo(() => queueChunks(personal.state), [personal.state]);
  const value: PlaybackSource = {
    jam: accountVisible ? jam.jam : undefined,
    jamElsewhere: accountVisible ? jamElsewhere : undefined,
    waveOffJam: () => {
      if (!jamElsewhere) return;
      if (auth.did && jamElsewhere.away?.includes(auth.did)) personal.leaveJam();
      setPastJam(jamName(jamElsewhere));
    },
    canSeek: !jam.jam || jam.jam.canSeek && jam.jam.phase === 'connected',
    seekPreview: jam.jam ? jam.jam.pendingSeekMs === undefined ? undefined : jam.jam.pendingSeekMs / 1000 : (pendingSeek?.source === sequence.current ? pendingSeek.seconds : undefined) ?? (remoteOutput || privatePlayback ? undefined : personal.restoredPosition),
    privatePlayback,
    forgetPrivateTrack: uri => {
      if (!privateMode.current || getAuth().did !== auth.did || getAuth().rpc !== auth.rpc) return;
      const previous = privateQueue.current;
      const next = withoutPrivateTrack(previous.queue, previous.index, uri);
      if (next.currentRemoved) {
        accounting.stop(); sourceEvents.current?.remove(); sequence.current++;
        player.pause(); player.replace(null);
        if (objectUrl.current) releaseGatedAudioUrl(objectUrl.current);
        objectUrl.current = null; setReady(false); setResolving(false); setStarting(null); setError(null); setPendingSeek(null);
      }
      privateQueue.current = { queue: next.queue, index: next.index };
      setQueue(next.queue); setIndex(next.index);
    },
    joinJam: input => { if (privateMode.current) { setError('play a public track before joining a jam.'); return; } setPastJam(''); personal.suspend(); jam.join(input); },
    leaveJam,
    jamCommand: intent => intent.action === 'play' || intent.action === 'pause' ? jam.setPlaying(intent.action === 'play', jam.jam?.state) : jam.command(intent),
    play, queue: accountVisible ? queue : [], current: accountVisible ? current : undefined, index: accountVisible ? index : -1, loading: shownLoading, preparing, error, status: presentationStatus, chunks: ownQueue ? undefined : chunks, canShuffle: canShuffle(ownQueue ? { entries: queue, index } : personal.state), outputElsewhere: !privatePlayback && !jam.jam && personal.outputElsewhere, ...elsewhereFields, deviceQueue: !privatePlayback && personal.deviceOnly, queueError: privatePlayback || jam.jam ? undefined : personal.queueError, keepPlaying: !privatePlayback && personal.keepPlaying, setKeepPlaying: value => { if (!privateMode.current) personal.setKeepPlaying(value); }, repeat: jam.jam ? 'off' : repeat, setRepeat: value => { if (privateMode.current) setRepeat(value); else if (!jam.active()) personal.setRepeat(value); }, toggle, setPlaying, next: () => { pressed('next'); return next(); },
    isPlaying: () => player.playing, pauseAtEnd: trackId => { pauseAtEnd.current = trackId; },
    pauseLocal: () => { pressed('pause'); setLockScreenSuspended(true); personal.suspend(); stopAudio(); },
    previous: () => {
      if (privateMode.current) { if (visiting.current && player.currentTime <= 3) { pressed('previous'); goOn(-1); } else if (player.currentTime > 3 || index === 0) seek(0); else { pressed('previous'); void load(queue, index - 1); } return; }
      const room = jam.state();
      if (jam.active()) {
        if (room && player.currentTime > 3 && jam.jam?.canSeek) jam.command({ action: 'seek', positionMs: 0 });
        else if (room && room.index > 0) jam.command({ action: 'selectTrack', index: room.index - 1 });
      } else if (personal.position() > 3 || index === 0) seek(0);
      else { pressed('previous'); personal.select(index - 1); }
    },
    seek,
    skip: (seconds) => { const base = privateMode.current ? player.currentTime : jam.jam ? (jam.jam.pendingSeekMs === undefined ? player.currentTime : jam.jam.pendingSeekMs / 1000) : pendingSeek?.source === sequence.current ? pendingSeek.seconds : personal.position(); seek(base + seconds); },
    jump: (at) => { pressed('queue'); if (privateMode.current) { void load(queue, at); return; } if (!jam.command({ action: 'selectTrack', index: at })) personal.select(at); },
    addToJam,
    enqueue: (track, quiet) => {
      if (jam.active()) { addToJam([track]); return; }
      if (isPrivateTrack(track)) { if (privateMode.current && track.artist.did === auth.did) setQueue(items => [...items, track]); else play(track); return; }
      if (privateMode.current) { toast.info('play a public track to change queues'); return; }
      if (!quiet) toast.success(`queued ${track.metadata.title}`, 3000, viewQueue);
      personal.enqueue(track);
    },
    enqueueAll: (tracks, label) => {
      if (jam.active()) { addToJam(tracks); return; }
      const available = tracks.filter(track => track.record.cid && !isPrivateTrack(track));
      if (privateMode.current) toast.info('play a public track to change queues'); else if (available.length) { toast.success(`queued ${label}`, 3000, viewQueue); personal.enqueueCollection(available, label); }
    },
    playNext: (track) => {
      if (jam.active() && isPrivateTrack(track)) { addToJam([track]); return; }
      if (isPrivateTrack(track)) { if (privateMode.current && track.artist.did === auth.did) setQueue(items => [...items.slice(0, index + 1), track, ...items.slice(index + 1)]); else play(track); return; }
      if (privateMode.current) { toast.info('play a public track to change queues'); return; }
      if (listensOnly()) return;
      toast.success(`playing ${track.metadata.title} next`, 3000, viewQueue);
      if (!jam.playNext([track])) personal.playNext(track);
    },
    remove: (at) => { if (privateMode.current) { setQueue(items => editPrivateQueue(items, index, { action: 'remove', at })); return; } if (jam.editQueue((items, current) => ({ queue: at > current ? items.filter((_, position) => position !== at) : items, index: current }))) return; if (at > index) personal.remove(at); },
    move: (from, to) => {
      if (privateMode.current) { setQueue(items => editPrivateQueue(items, index, { action: 'move', from, to })); return; }
      if (jam.editQueue((items, at) => {
        if (from <= at || to <= at || from >= items.length || to >= items.length) return { queue: items, index: at };
        const reordered = items.slice(); const [track] = reordered.splice(from, 1); reordered.splice(to, 0, track);
        return { queue: reordered, index: at };
      })) return;
      personal.move(from, to);
    },
    clear: () => { if (privateMode.current) { setQueue(items => editPrivateQueue(items, index, { action: 'clear' })); return; } jam.editQueue((items, at) => ({ queue: items.slice(0, at + 1), index: at })); },
    clearChunk: chunk => {
      if (ownQueue || jam.active()) return;
      const count = chunk.end - Math.max(chunk.at, index + 1), undo = personal.clearChunk(chunk);
      if (undo) toast.success(`cleared ${count} from ${chunk.label ?? 'your songs'}`, 6000, { label: 'undo', run: undo });
    },
    shuffle: () => {
      if (privateMode.current) { setQueue(items => editPrivateQueue(items, index, { action: 'shuffle' })); return; }
      if (jam.editQueue((items, at) => {
        const shuffled = items.slice();
        for (let i = shuffled.length - 1; i > at + 1; i--) { const j = at + 1 + Math.floor(Math.random() * (i - at)); [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]; }
        return { queue: shuffled, index: at };
      })) return;
      personal.shuffle();
    }
  };
  useBlockedQueue(value, !privateMode.current && !value.jam);
  useWarmUpcoming(value.queue[value.index + 1], status.duration - status.currentTime);
  const shown = value.current;
  useRemoteTrackControls(player, lockScreenSuspended ? 'yielded' : shown && ready && !remoteOutput ? {
    metadata: { title: shown.metadata.title, artist: artistName(shown), artworkUrl: trackArtwork(shown) },
    previous: value.canSeek ? value.previous : undefined,
    next: value.canSeek && (value.index + 1 < value.queue.length || !value.jam && (value.keepPlaying || value.repeat === 'all')) ? () => void value.next() : undefined,
  } : null);
  return <PlaybackScope value={value}>{children}</PlaybackScope>;
}

export { playerShowsPause, usePlayback, usePlaybackActions, usePlaybackClock, usePlaybackTime } from './playback-context';
