import { noAnswer, PlainError, sayFailure } from '@plyr/next-core/plain-error';
import { EmbedCaptureAnalysis } from './embed/capture-analysis';
import type { EmbedSnapshot } from '@plyr/next-core/embed-events';
import { tracePlayback, urlHost } from '@plyr/next-core/playback-diagnostics';
import type { RadioStation } from '@plyr/next-core/radio';
import type { Track } from '@plyr/next-core/api';
import { ListeningSession } from '@plyr/next-core/listening-session';
import { createPersonalPlayback, type PersonalPlaybackTarget } from '@plyr/next-core/personal-playback';
import { createQueueAdmission } from '@plyr/next-core/personal-queue-join';
import { deviceLabel } from '@plyr/next-core/device-label';
import { canShuffle, type QueueChunk } from '@plyr/next-core/queue-state';
import { keepPlayingSource } from '@plyr/next-core/keep-playing';
import { blockedSet } from './blocked-accounts';
import type { createJamPlayback, ActiveJam } from '@plyr/next-core/jam-playback';
import type { JamIntent, JamLook } from '@plyr/next-core/jam-connection';
import { jamAddedWords } from '@plyr/next-core/jam-words';
import { PICK_UP_DELAYS_MS, PickUp } from '@plyr/next-core/pick-up';
import { PlayOutbox } from '@plyr/next-core/play-outbox';
import { playMetrics } from '@plyr/next-core/play-metrics';
import { artistName } from '@plyr/next-core/artist-name';
import { subscribeCatalogChanges } from '@plyr/next-core/catalog/changes';
import { ApiError } from '@plyr/next-core/api';
import { hiddenCopy, listedCopy, madePublic, notThere } from '@plyr/next-core/moved-track';
import { nowPlayingArtwork, trackArtwork } from '@plyr/next-core/artwork';
import { editPrivateQueue, withoutPrivateTrack } from '@plyr/next-core/publishing/private-music';
import { isPrivateTrack, playsWith } from '@plyr/next-core/track-access';
import { privateLibrary, privateMusic } from './private-library';
import { scrobble, showNowPlaying } from './teal';
import { prefs, setPrefs } from './prefs.svelte';
import { api } from './api';
import { inUse, watchUse } from './in-use';
import { auth } from './auth';
import { authConfig } from './auth-config';
import { playbackSource } from './media/playback-source';
import { isGatedTrack, readyTrack, timeGatedStart } from './media/gated-warm';
import type { AudioSource } from './media/gated-audio';
import { joinLiveEdge, liveStream } from './media/live-stream';
import { consumeQueueLogin, registerQueueLogin } from './storage/queue-login';
import { playOutboxStorage } from './storage/play-outbox-storage';
import { queueStorage } from './storage/queue-storage';
import { sayNeed } from './jam/needs';
import type { Did } from '@plyr/next-core/auth-state';
import { toast } from './toast.svelte';

const admit = createQueueAdmission(authConfig, {}, typeof navigator === 'undefined' ? '' : deviceLabel(navigator.userAgent));

/** Waits this long, or until the browser says it's online again. */
function connectionOr(ms: number, signal: AbortSignal) {
	return new Promise<void>(resolve => {
		const waits = new AbortController(), done = () => { clearTimeout(timer); waits.abort(); resolve(); };
		const timer = setTimeout(done, ms);
		window.addEventListener('online', done, { signal: waits.signal });
		signal.addEventListener('abort', done, { signal: waits.signal });
	});
}

/** Whether anything answers at an address, even with a refusal. */
const answers = (url: string) => fetch(url, { method: 'HEAD', mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(5_000) }).then(() => true, () => false);

class Player {
	queue = $state.raw<Track[]>([]);
	index = $state(-1);
	current = $derived(this.queue[this.index]);
	playing = $state(false);
	loading = $state(false);
	#wantsPlay = $state(false); // a press asked for sound and none came yet; a queue load or restore alone does not count
	get starting() { return this.#wantsPlay && !this.error && !this.liveStation && (this.loading || this.snapshot.waiting); }
	/** the track's audio is still being copied to the streaming origin */
	preparing = $state(false);
	time = $state(0);
	length = $state(0);
	volume = $state(1);
	#lastAudibleVolume = 1;
	error = $state<string>();
	repeat = $state<PersonalPlaybackTarget['repeat']>('off');
	get keepPlaying() { return prefs.keepPlaying; }
	get continuesPlaying() { return this.snapshot.keepPlaying ?? this.keepPlaying; }
	setKeepPlaying(value: boolean) {
		setPrefs({ keepPlaying: value });
		this.#model.setKeepPlaying(value);
	}
	nowPlaying = $state(false);
	#keyboardOpenedNowPlaying = false;
	get focusNowPlayingSheet() { return !this.#keyboardOpenedNowPlaying; }
	openNowPlaying(keyboard = false) {
		this.#keyboardOpenedNowPlaying = keyboard;
		this.nowPlaying = true;
	}
	queueOpen = $state(false);
	/** Bumped to ask the layout to show the queue (panel on desktop, page on phones). */
	queueRequest = $state(0);
	privateMode = $state(false);
	/** An entry of the main queue that is only you now plays in private mode; the queue goes on once it's over. */
	#visiting = false;
	liveStation = $state.raw<RadioStation>();
	liveListening = $state(false);
	jam = $state.raw<ActiveJam>();
	get localMode() { return this.privateMode || !!this.liveStation || !!this.jam; }
	get canEditPublicQueue() { return !this.privateMode && !this.liveStation; }
	get canSeek() { return !this.jam || this.jam.canSeek && this.jam.phase === 'connected'; }
	#jam: ReturnType<typeof createJamPlayback> | undefined;
	#leaveRadio: (() => void) | undefined;
	#liveClock: (() => number) | undefined;
	#liveOccurrence: string | undefined;
	#liveSync = 0;
	#liveBroadcast = false;
	/** The broadcast on air, kept so a drop can reconnect to it, and how many reconnects in a row have not played yet. */
	#liveSource: { track: Track; url: string } | undefined;
	#liveReconnects = 0;
	/** A broadcast is airing and audible: a station read that briefly misses it must not cut it off. */
	get airingBroadcast() { return this.#liveBroadcast && this.playing; }
	#embedded = false;
	get outputElsewhere() { return !this.localMode && this.snapshot.outputElsewhere; }
	/** The other open device that holds the sound, playing or paused. */
	get elsewhere() { return this.localMode || this.#embedded ? undefined : this.snapshot.elsewhere; }
	/** What play buttons show: sound here, or sound on the device that holds it. */
	get playingAnywhere() { return this.elsewhere ? this.elsewhere.playing : this.playing; }
	/** Whether the player's own play button shows pause: on air, or a press still starting, which a second press stops. */
	get showsPause() { return this.liveStation ? this.liveListening : this.playingAnywhere || this.starting; }
	get devices() { return this.localMode || this.#embedded ? [] : this.snapshot.devices; }
	/** A jam left or waved off here, not offered again on this page */
	#pastJam = $state('');
	/** The jam this account is in on another device, or was in here before the page reloaded. */
	get jamElsewhere() {
		const jam = this.localMode || this.#embedded ? undefined : this.snapshot.jam;
		return jam && jam.host + '~' + jam.key !== this.#pastJam ? jam : undefined;
	}
	/** Stops offering that jam, and leaves it for good when none of the account's devices has it open. */
	waveOffJam() {
		const jam = this.jamElsewhere, did = auth.getAuth().did;
		if (!jam) return;
		if (did && jam.away?.includes(did)) this.#model.leaveJam();
		this.#pastJam = jam.host + '~' + jam.key;
	}
	get clientId() { return this.#model.clientId; }
	/** The open device that makes the sound, this one included. */
	get holder() { const personal = this.localMode || this.#embedded ? undefined : this.snapshot.remote?.personal; return personal && !personal.disconnected ? personal.output?.clientId : undefined; }
	/** Bring the sound to this device. */
	listenHere() { if (this.#model.transfer()) this.#wantsPlay = true; else toast.error('couldn’t reach your other devices. try again.'); }
	/** Send the sound to another open device. */
	playOn(clientId: string) {
		if (clientId === this.holder) return;
		if (clientId === this.clientId) this.listenHere();
		else if (!this.#model.transfer(clientId)) toast.error('couldn’t reach your other devices. try again.');
	}
	#publicRepeat: PersonalPlaybackTarget['repeat'] = 'off';
	#embedInstance = '';
	#embedAnalysis: EmbedCaptureAnalysis | undefined;
	get embedLiveAvailable() { return this.#embedAnalysis?.available ?? false; }
	get embedAnalysisStatus() { return this.#embedAnalysis?.status ?? 'disabled'; }
	readEmbedAnalysis() { return this.#embedAnalysis?.read() ?? null; }
	subscribeEmbedAnalysis(value: boolean) { this.#embedAnalysis?.subscribe(value); }
	#embedDiscontinuity = 0;
	embedSnapshot(): EmbedSnapshot {
		const audio = this.#audio;
		const track = this.#mediaTrack;
		return {
			instance: this.#embedInstance, discontinuity: this.#embedDiscontinuity, audioContent: null,
			track: track ? { uri: track.record.uri, cid: track.record.cid } : null,
			state: this.error ? 'error' : !audio || !track ? this.loading ? 'buffering' : 'idle' : audio.error ? 'error' : audio.seeking ? 'seeking'
				: audio.ended ? 'ended' : audio.paused ? 'paused' : audio.readyState < 3 ? 'buffering' : 'playing',
			position: audio?.currentTime ?? 0,
			duration: audio && Number.isFinite(audio.duration) ? audio.duration : null,
			rate: audio?.playbackRate ?? 1, visible: document.visibilityState === 'visible'
		};
	}
	#audio: HTMLAudioElement | undefined;
	#audioSource: AbortController | undefined;
	#releaseMedia: (() => void) | undefined;
	#mediaTrack: Track | undefined;
	#startAt: { uri: string; seconds: number } | undefined;
	#listening = new ListeningSession();
	#token = 0;
	#outbox: PlayOutbox | undefined;
	#pickUp = new PickUp();
	/** where a song whose audio broke off goes on from */
	#broken: { source: AbortController; seconds: number } | undefined;
	#stop: (() => void) | undefined;
	#model = createPersonalPlayback({
		target: (): PersonalPlaybackTarget => ({
			current: this.current,
			ready: !!this.#audio && !!this.#mediaTrack && this.#audio.readyState >= 1,
			// a song waiting for its connection still counts as playing, at the place it broke off
			position: () => this.#pickUp.active && this.#broken ? this.#broken.seconds : this.#audio?.currentTime ?? 0,
			playing: () => this.#pickUp.active || !!this.#audio && !this.#audio.paused,
			load: (tracks, index) => this.#takePrepared(tracks[index]) ? Promise.resolve(true) : this.#load(tracks, index),
			visit: (track, seconds) => this.#visit(track, seconds),
			endVisit: () => { if (this.#visiting) this.#backToQueue(false); },
			loaded: () => this.#ready(),
			prepare: (tracks, index, seconds) => { void this.#prepare(tracks[index], seconds); },
			seek: seconds => this.#seekMedia(seconds),
			// a song waiting for its connection starts by itself
			play: () => { if (this.#pickUp.active) this.#wantsPlay = true; else this.#playMedia(); },
			// paused with no press on its way: nothing here is about to play any more
			pause: () => { this.#pause(); if (!this.snapshot.waiting) this.#wantsPlay = false; },
			setQueue: (tracks, index) => { if (!this.localMode && !this.#embedded) { this.queue = tracks; this.index = index; } },
			suspended: this.localMode,
			repeat: this.repeat,
			keepPlaying: this.keepPlaying,
			duration: () => this.length,
			listen: () => this.#listening.listen,
			carry: listen => this.#listening.carry(listen),
			setRepeat: value => { this.repeat = value; },
			error: message => { this.error = message; }
		}),
		account: () => {
			const account = auth.getAuth();
			return {
				ready: account.ready,
				did: account.did,
				accountSync: account.accountSync,
				join: account.agent ? (client, seed, resume) => admit(account, client, seed, resume) : undefined
			};
		},
		storage: queueStorage,
		id: () => crypto.randomUUID(),
		resolve: api.resolveTracks,
		hidden: id => {
			const account = auth.getAuth();
			return hiddenCopy(id, account.did, authConfig.NSID.track, rkey => privateMusic(account).track(rkey));
		},
		recent: keepPlayingSource(api, { did: () => auth.getAuth().did ?? undefined, hiddenTags: () => prefs.hiddenTags, blocked: blockedSet }),
		consumeLogin: consumeQueueLogin,
		socket: url => new WebSocket(url)
	});
	snapshot = $state.raw(this.#model.getSnapshot());

	mount(embedded = false) {
		this.#embedded = embedded;
		this.#embedAnalysis = embedded ? new EmbedCaptureAnalysis(new URL(location.href).searchParams.get('analysis') === 'live') : undefined;
		this.#outbox = new PlayOutbox({
			storage: playOutboxStorage,
			send: api.recordPlay,
			onReceipt: receipt => playMetrics.observe(receipt.track_id, receipt.play_count)
		});
		const update = () => {
			this.snapshot = this.#model.getSnapshot();
			if (!this.localMode && this.#model.hasRemoteClock()) this.time = this.#model.position();
		};
		const unsubscribe = this.#model.subscribe(update);
		let previous: ReturnType<typeof auth.getAuth> | undefined;
		let unfollow: (() => void) | undefined;
		const changeAccount = () => {
			const account = auth.getAuth();
			if (!account.ready || previous && account.did === previous.did && account.agent === previous.agent && account.accountSync === previous.accountSync) return;
			this.#stop?.();
			if (previous?.did && previous.agent !== account.agent) {
				this.#closeJam();
				this.#resetOutput();
				this.#setMediaSession();
			}
			previous = account;
			unfollow?.();
			unfollow = account.did ? subscribeCatalogChanges(account.did, () => void this.#followPrivate()) : undefined;
			this.#stop = this.#model.start();
		};
		const unsubscribeAuth = embedded ? undefined : auth.subscribe(changeAccount);
		const unregisterLogin = embedded ? undefined : registerQueueLogin(this.#model.prepareLogin);
		if (!embedded) changeAccount();
		const progress = () => this.#model.checkpoint();
		const retry = () => { this.#outbox?.retry(); this.#pickUp.now(); };
		const sync = embedded ? undefined : setInterval(this.#model.tick, 5_000);
		const clock = embedded ? undefined : setInterval(() => {
			if (this.#model.hasRemoteClock()) this.time = this.#model.position();
		}, 250);
		window.addEventListener('pagehide', progress);
		window.addEventListener('online', retry);
		const unwatchUse = embedded ? undefined : watchUse(() => { if (this.elsewhere) this.#model.refresh(); });
		const clearMediaSession = this.#setMediaSession();
		return () => {
			progress();
			this.#embedAnalysis?.close();
			this.#embedAnalysis = undefined;
			unsubscribe();
			unsubscribeAuth?.();
			unfollow?.();
			unregisterLogin?.();
			this.#stop?.();
			this.#stop = undefined;
			this.#outbox?.dispose();
			this.#closeJam();
			this.#resetOutput();
			clearMediaSession?.();
			window.removeEventListener('pagehide', progress);
			window.removeEventListener('online', retry);
			unwatchUse?.();
			clearInterval(sync);
			clearInterval(clock);
		};
	}

	/** A press that should make sound here, for the speed log. */
	#pressed(by: 'play' | 'resume' | 'pause' | 'next' | 'previous' | 'queue') { if (!this.jam && !this.liveStation && !this.elsewhere) tracePlayback('press', { by }); }

	play(track: Track, collection?: Track[], label?: string) {
		this.#pressed('play');
		this.#wantsPlay = true;
		this.#startAt = undefined;
		this.#audioElement();
		const { tracks, at } = playsWith(track, collection);
		if (this.#embedded) {
			if (isPrivateTrack(track)) return;
			if (this.liveStation) this.stopRadio();
			this.#startLocal(tracks, at);
			return;
		}
		// a jam is everyone's: a press puts the song in line and never cuts off the one that's on
		if (this.jam) { this.addToJam([track]); return; }
		if (isPrivateTrack(track)) {
			if (!privateLibrary.ownsPrivateTrack(track, auth.getAuth().did)) return;
			if (!this.privateMode) this.#holdQueue();
			this.privateMode = true;
			this.#visiting = false;
			this.#startLocal(tracks, at);
			return;
		}
		if (this.localMode) this.#leaveLocalMode();
		this.#model.play(track, collection && tracks, label);
	}

	/** Puts songs in line for everyone in the jam, and says so with a way to skip to them. */
	addToJam(tracks: Track[]) {
		if (this.#listensOnly()) return;
		const added = this.#jam?.add(tracks);
		if (!added) return;
		const { words, good, playNow } = jamAddedWords(added.outcome, added.count);
		toast.add(words, good ? 'success' : 'info', playNow ? 5000 : 4000, playNow ? { label: 'play now', run: () => { this.#jam?.playAdded(tracks); }, stays: true } : undefined, 'jam add');
	}

	canPlayFrom(track: Track) {
		return !this.jam || this.canSeek && this.current?.record.uri === track.record.uri;
	}

	playFrom(track: Track, seconds: number) {
		if (!Number.isFinite(seconds) || seconds < 0 || isPrivateTrack(track)) return;
		if (this.jam) {
			if (this.canPlayFrom(track)) {
				this.seek(seconds);
				if (!this.playing) this.jamCommand({ action: 'play' });
			}
			return;
		}
		const { uri } = track.record;
		const current = !this.liveStation && this.current?.record.uri === uri;
		const waiting = this.loading || this.snapshot.waiting;
		if (current && this.playing && this.#mediaTrack?.record.uri === uri && this.#audio && this.#audio.readyState >= 1) {
			this.seek(seconds);
			return;
		}
		const start = { uri, seconds };
		if (!current || (!waiting && !this.#mediaTrack && !this.snapshot.remote)) {
			this.play(track);
			this.#startAt = start;
		} else {
			this.#startAt = start;
			if (!waiting) this.toggle();
		}
	}

	#startLocal(tracks: Track[], at: number) {
		this.#wantsPlay = true;
		[this.queue, this.index] = [tracks, at];
		void this.#load(tracks, at).then(ready => {
			if (ready === 'gone') this.error = 'this track is unavailable';
			else if (ready && this.#wantsPlay) this.#playMedia();
		});
	}

	#visit(track: Track, seconds: number) {
		if (this.localMode || this.#embedded || !privateLibrary.ownsPrivateTrack(track, auth.getAuth().did)) return;
		this.#holdQueue();
		this.privateMode = true;
		this.#visiting = true;
		this.#startAt = seconds > 0 ? { uri: track.record.uri, seconds } : undefined;
		this.#startLocal([track], 0);
	}
	/** Back in the main queue, with whatever was open still open. */
	#backToQueue(playing = true) {
		const { nowPlaying, queueOpen } = this;
		this.#leaveLocalMode();
		this.nowPlaying = nowPlaying;
		this.queueOpen = queueOpen;
		this.#wantsPlay = playing;
	}
	#goOn(step: 1 | -1) {
		this.#backToQueue();
		void this.#model.goOn(step).then(() => { if (!this.snapshot.waiting && !this.loading) this.#wantsPlay = false; });
	}
	/** An only-you track that wouldn't load may be public by now: the main queue plays it then. */
	async #playListed(track: Track) {
		const account = auth.getAuth();
		const token = this.#audioSource;
		const listed = await listedCopy(track.id, account.did, authConfig.NSID.track, id => api.track(id, { fresh: true })).catch(() => undefined);
		if (!listed || token !== this.#audioSource || !this.privateMode || auth.getAuth().agent !== account.agent) return false;
		this.#backToQueue();
		void this.#model.playAmong(listed);
		return true;
	}
	/** The only-you track playing here was made public: the main queue takes it over where it is. */
	async #followPrivate() {
		const track = this.current;
		if (!this.privateMode || !track) return;
		const account = auth.getAuth();
		const token = this.#audioSource;
		const listed = await madePublic(track, account.did, authConfig.NSID.track, {
			hidden: rkey => privateMusic(account).track(rkey), listed: id => api.track(id, { fresh: true })
		}).catch(() => undefined);
		const playing = this.playing || this.starting;
		// paused with no main queue to wait in, it stays as it is until it's played
		if (!listed || token !== this.#audioSource || !this.privateMode || auth.getAuth().agent !== account.agent || !playing && !this.snapshot.state.entries.length) return;
		const position = this.#audio?.currentTime ?? 0;
		this.#backToQueue(playing);
		void this.#model.playAmong(listed, { position, playing });
	}

	#resetOutput() {
		this.#startAt = undefined;
		this.#dropRadio();
		this.#dropMedia();
		this.privateMode = false;
		this.#visiting = false;
		this.repeat = 'off';
		this.queueOpen = false;
		this.queue = [];
		this.index = -1;
		this.nowPlaying = false;
		this.time = 0;
		this.length = 0;
		this.playing = false;
		this.loading = false;
		this.error = undefined;
		this.#clearMediaSession();
	}

	#leaveLocalMode() {
		this.#resetOutput();
		this.repeat = this.#publicRepeat;
		if (!this.#embedded) this.#model.restore();
		this.#setMediaSession();
	}

	#holdQueue() {
		if (!this.localMode) {
			this.#publicRepeat = this.repeat;
			this.#model.suspend();
		}
		if (this.jam) this.#jam?.leave(false);
		this.#dropRadio();
	}

	async joinJam(room: Pick<ActiveJam, 'host' | 'key'>, admit: Parameters<ReturnType<typeof createJamPlayback>['join']>[0]['admit'], guard: () => void, keepSound = false) {
		const account = auth.getAuth();
		if (!account.did || !account.agent || !account.jamSpace) throw new PlainError('enable jams to join this room.');
		if (this.privateMode) throw new PlainError('play a public track before joining a jam.');
		const [{ createJamPlayback }, { accountRecords }, { TID }] = await Promise.all([
			import('@plyr/next-core/jam-playback'), import('@plyr/next-core/jam-records'), import('@atproto/common-web')
		]);
		guard();
		if (auth.getAuth().agent !== account.agent) throw new PlainError('account changed. try again.');
		if (this.privateMode) throw new PlainError('play a public track before joining a jam.');
		if (!this.jam) this.#holdQueue();
		this.#jam ??= createJamPlayback({
			did: account.did, track: api.track, socket: url => new WebSocket(url),
			changed: jam => { this.jam = jam; },
			records: room => accountRecords(auth.getAuth(), authConfig.JAM_SPACE.type, room, () => TID.nextStr()),
			admitTo: async (host, key) => (await import('$lib/jam-space')).joinJam({ agent: account.agent }, host as Did, key),
			ended: () => { this.leaveJam(); toast.add('the jam has ended', 'info'); },
			target: () => ({
				queue: this.queue, index: this.index, current: this.current,
				ready: !!this.#mediaTrack && (this.#audio?.readyState ?? 0) >= 1, buffering: this.loading,
				position: () => this.#audio?.currentTime ?? 0, playing: () => !!this.#audio && !this.#audio.paused,
				load: (tracks, index) => { this.queue = tracks; this.index = index; return this.#load(tracks, index); },
				loaded: async () => {
					const source = this.#audioSource;
					try { await this.#ready(); }
					finally { if (source === this.#audioSource) this.loading = false; }
				},
				seek: seconds => this.#seekMedia(seconds), play: () => this.#playMedia(), pause: () => this.#pause(),
				setQueue: (tracks, index) => { this.queue = tracks; this.index = index; },
				clear: () => this.#resetOutput()
			})
		});
		this.repeat = 'off';
		this.#startAt = undefined;
		if (!keepSound) this.#dropMedia();
		this.#pastJam = '';
		this.#jam.join({ ...room, admit });
	}

	leaveJam() {
		if (!this.jam) return;
		this.#pastJam = this.jam.host + '~' + this.jam.key;
		this.#jam?.leave(false);
		this.#leaveLocalMode();
	}

	#closeJam() {
		this.#jam?.close();
		this.#jam = undefined;
		this.jam = undefined;
	}

	jamCommand(intent: JamIntent) {
		if (intent.action === 'play' || intent.action === 'pause') this.#jam?.setPlaying(intent.action === 'play', this.jam?.state);
		else this.#jam?.command(intent);
	}

	/** the host's pick of how everyone sees the people in the jam */
	pickJamLook(look: JamLook) { this.#jam?.pickLook(look); }

	/** `listening` false tunes in paused: a shared station link shows what's on and waits for the tap browsers require. */
	startRadio(station: RadioStation, leave: () => void, listening = true) {
		if (this.liveStation?.slug === station.slug) return;
		this.#holdQueue();
		this.privateMode = false;
		this.#dropMedia();
		this.#audioElement();
		this.liveStation = station;
		this.#leaveRadio = leave;
		this.liveListening = listening;
		this.queueOpen = false;
		this.queue = [];
		this.index = -1;
		this.repeat = 'off';
		this.playing = false;
		this.loading = listening;
		this.time = this.length = 0;
		this.error = undefined;
		this.#clearMediaSession();
		this.#setMediaSession(true);
	}

	livePosition() { return this.#liveClock?.() ?? 0; }

	stopRadio() {
		if (this.liveStation) this.#leaveLocalMode();
	}

	#dropRadio() {
		this.#leaveRadio?.();
		this.#leaveRadio = undefined;
		this.#liveClock = undefined;
		this.#liveOccurrence = undefined;
		this.#liveBroadcast = false;
		this.#liveSource = undefined;
		this.liveStation = undefined;
		this.liveListening = false;
		this.#liveSync++;
	}

	async setRadioTrack(track: Track, url: string, occurrence: string, clock: () => number, broadcast = false) {
		if (!this.liveStation) return;
		this.#liveClock = clock;
		if (this.#liveOccurrence === occurrence) return;
		this.#liveOccurrence = occurrence;
		this.#liveBroadcast = broadcast;
		this.#liveSource = broadcast ? { track, url } : undefined;
		this.queue = [track];
		this.index = 0;
		const audio = this.#audioElement();
		const ready = await this.#loadMedia(track, signal => broadcast ? liveStream(url, audio, signal) : Promise.resolve({ url }), track.id.startsWith('trk_'));
		if (ready !== true) return;
		if (this.liveListening) void this.#resumeRadio();
		else this.loading = false;
	}

	clearRadioTrack() {
		if (!this.liveStation || !this.current) return;
		this.#liveOccurrence = undefined;
		this.#liveClock = undefined;
		this.#dropMedia();
		this.queue = [];
		this.index = -1;
		this.playing = false;
		this.loading = this.liveListening;
		this.#clearMediaSession();
	}

	setRadioListening(value: boolean) {
		if (!this.liveStation) return;
		this.liveListening = value;
		if (value) void this.#resumeRadio();
		else {
			this.#liveSync++;
			this.#pause();
			this.loading = false;
		}
	}

	/** A broadcast that drops (a playlist hiccup ends or errors the element) reconnects at the live edge instead of going quiet. */
	#reconnectBroadcast() {
		const source = this.#liveSource;
		const occurrence = this.#liveOccurrence;
		const clock = this.#liveClock;
		if (!source || !occurrence || !clock || !this.liveStation || !this.liveListening || this.#liveReconnects >= 5) return false;
		const delay = Math.min(8000, 1000 * 2 ** this.#liveReconnects++);
		setTimeout(() => {
			if (this.#liveSource !== source || this.#liveOccurrence !== occurrence || !this.liveListening) return;
			this.#liveOccurrence = undefined;
			void this.setRadioTrack(source.track, source.url, occurrence, clock, true);
		}, delay);
		this.loading = true;
		return true;
	}

	async #resumeRadio() {
		const clock = this.#liveClock;
		const signal = this.#audioSource?.signal;
		if (!this.liveStation || !this.liveListening || !clock || !signal) return;
		const request = ++this.#liveSync;
		const current = () => !signal.aborted && request === this.#liveSync && this.liveListening;
		this.loading = true;
		this.error = undefined;
		if (!signal.aborted && !this.#audio?.src) return; // pressed before the stream arrived: setRadioTrack starts it when it does
		try {
			await this.#ready();
			if (!current()) return;
			if (this.#liveBroadcast) joinLiveEdge(this.#audio);
			else this.#setPosition(Math.min(clock(), this.duration));
			this.#playMedia();
		} catch {
			if (current()) {
				this.loading = false;
				this.liveListening = false;
				this.error = 'could not play this station';
			}
		}
	}

	forgetPrivateTrack(uri: string) {
		if (!this.privateMode) return;
		const remaining = withoutPrivateTrack(this.queue, this.index, uri);
		if (remaining.currentRemoved) this.#leaveLocalMode();
		else { this.queue = remaining.queue; this.index = remaining.index; }
	}

	toggle() {
		if (this.#jam?.toggle()) return;
		if (this.liveStation) { this.setRadioListening(!this.liveListening); return; }
		if (!this.current) return;
		const elsewhere = this.elsewhere;
		if (elsewhere && this.#model.steer(elsewhere.playing ? 'pause' : 'play')) return;
		const pause = this.playing && !this.outputElsewhere || this.starting;
		this.#wantsPlay = !pause;
		this.#pressed(pause ? 'pause' : 'resume');
		if (this.privateMode || this.#embedded) {
			if (pause) this.#pause();
			else if (this.#mediaTrack && this.#audio?.src) this.#playMedia();
			else this.#startLocal(this.queue, this.index);
			return;
		}
		if (pause) { this.#model.checkpoint(); this.#pause(); }
		if (this.#model.command({ action: pause ? 'pause' : 'play' }) || pause) return;
		if (!this.#model.resume()) {
			const current = this.current;
			if (this.#mediaTrack?.id === current.id && this.#audio?.src) this.#playMedia();
			else this.play(current, this.queue);
		}
	}

	seek(seconds: number) {
		if (this.liveStation) return;
		const duration = this.duration;
		const position = Math.min(Math.max(0, seconds), duration);
		if (!Number.isFinite(position) || duration <= 0) return;
		if (this.#jam?.command({ action: 'seek', positionMs: Math.round(position * 1000) })) return;
		if (this.privateMode || this.#embedded) {
			// audio still loading has nowhere to go yet: it starts there
			if (this.current && !this.#audio?.readyState) { this.#startAt = { uri: this.current.record.uri, seconds: position }; this.time = position; }
			else this.#setPosition(position);
			return;
		}
		if (this.snapshot.remote) {
			if (this.#model.seeksHere()) this.#setPosition(position);
			this.#model.command({ action: 'seek', positionMs: Math.round(position * 1000) });
		} else if (!this.#model.defer(position)) this.#setPosition(position);
	}

	/** what's still to come in the jam, by record address */
	jamNext = $derived.by(() => this.jam ? new Set(this.queue.slice(this.index + 1).map(track => track.record.uri)) : undefined);
	get position() {
		if (this.jam?.pendingSeekMs !== undefined) return this.jam.pendingSeekMs / 1000;
		return this.localMode ? this.time : this.snapshot.restoredPosition ?? this.time;
	}
	get duration() {
		return !this.localMode && this.snapshot.remote ? this.#model.duration() : this.length || this.current?.metadata.duration_seconds || 0;
	}
	setVolume(value: number) {
		this.volume = Math.min(1, Math.max(0, value));
		if (this.volume > 0) this.#lastAudibleVolume = this.volume;
		if (this.#audio) this.#audio.volume = this.volume;
	}
	toggleMute() {
		this.setVolume(this.volume === 0 ? this.#lastAudibleVolume : 0);
	}
	previous() {
		if (this.liveStation) return;
		if (this.#visiting && this.position <= 3) { this.#pressed('previous'); this.#goOn(-1); return; }
		if (this.position > 3 || this.index === 0) this.seek(0);
		else { this.#pressed('previous'); this.jump(this.index - 1); }
	}
	next() {
		this.#startAt = undefined;
		if (this.liveStation) return;
		this.#pressed('next');
		if (this.jam) {
			const room = this.jam.state;
			if (room && room.index + 1 < room.queue.length) this.#jam?.command({ action: 'selectTrack', index: room.index + 1 });
			else this.#jam?.command({ action: 'pause' });
			return;
		}
		if (!this.privateMode && !this.#embedded) { if (this.playing) this.#wantsPlay = true; return this.#model.next(); }
		if (this.#visiting && this.index + 1 >= this.queue.length) { this.#goOn(1); return; }
		if (this.index + 1 < this.queue.length) this.jump(this.index + 1);
		else if (this.repeat === 'all' && this.queue.length) this.jump(0);
	}
	jump(index: number, playing?: boolean) {
		this.#pressed('queue');
		this.#startAt = undefined;
		if (this.liveStation) return;
		if (this.#jam?.command({ action: 'selectTrack', index, playing })) return;
		if (!this.privateMode && !this.#embedded) { this.#wantsPlay = true; this.#model.select(index); }
		else if (this.queue[index]) this.#startLocal(this.queue, index);
	}
	/** quiet: the caller already shows the track as added, so skip the toast */
	enqueue(track: Track, quiet = false) {
		this.#add(track, false, quiet);
	}
	/** Puts the track right after the one playing, ahead of other picks. */
	playNext(track: Track) {
		this.#add(track, true);
	}
	#add(track: Track, next: boolean, quiet = false) {
		if (this.liveStation) return;
		const title = track.metadata.title || 'untitled';
		if (this.jam && (!next || isPrivateTrack(track))) { this.addToJam([track]); return; }
		if (isPrivateTrack(track)) {
			if (!privateLibrary.ownsPrivateTrack(track, auth.getAuth().did)) return;
			if (!this.privateMode) { this.play(track); return; }
			this.queue = next ? [...this.queue.slice(0, this.index + 1), track, ...this.queue.slice(this.index + 1)] : [...this.queue, track];
		} else if (this.privateMode) {
			return;
		} else if (this.#listensOnly()) {
			return;
		} else if (!this.#jam?.playNext([track])) {
			if (!this.current) { this.play(track); return; }
			if (next) this.#model.playNext(track); else this.#model.enqueue(track);
		}
		if (!quiet) this.#sayQueued(next ? `playing ${title} next` : `queued ${title}`);
	}
	/** In a jam this account can't add to yet: says what it needs. */
	#listensOnly() {
		const need = this.jam && this.#jam?.needs();
		if (need) sayNeed(this.jam!, need);
		return !!need;
	}
	#sayQueued(words: string) {
		toast.add(words, 'success', 3000, { label: 'view queue', run: () => { this.queueRequest++; } });
	}
	/** `label` names it in the queue. quiet: the queue itself is on screen, so skip the toast */
	enqueueCollection(tracks: Track[], label: string, quiet = false) {
		if (!this.canEditPublicQueue) return;
		const available = tracks.filter(track => track.record.cid && !isPrivateTrack(track));
		if (this.jam) { this.addToJam(available); return; }
		this.#model.enqueueCollection(available, label);
		if (!quiet && available.length) this.#sayQueued(`queued ${label}`);
	}
	remove(index: number) {
		if (this.liveStation) return;
		if (this.#jam?.editQueue((items, current) => ({ queue: items.filter((_, at) => at !== index || at <= current), index: current }))) return;
		if (this.privateMode) this.queue = editPrivateQueue(this.queue, this.index, { action: 'remove', at: index });
		else this.#model.remove(index);
	}
	move(from: number, to: number) {
		if (this.liveStation) return;
		if (this.#jam?.editQueue((items, index) => {
			if (from > index && to > index && items[from] && items[to]) items.splice(to, 0, ...items.splice(from, 1));
			return { queue: items, index };
		})) return;
		if (this.privateMode) this.queue = editPrivateQueue(this.queue, this.index, { action: 'move', from, to });
		else this.#model.move(from, to);
	}
	/** A jam's queue, or one that stays on this page. The account's queue is cleared a piece at a time. */
	clear() {
		if (this.liveStation) return;
		if (this.#jam?.editQueue((items, index) => ({ queue: items.slice(0, index + 1), index }))) return;
		if (this.privateMode) this.queue = editPrivateQueue(this.queue, this.index, { action: 'clear' });
	}
	clearChunk(chunk: QueueChunk) {
		if (this.liveStation || this.localMode) return;
		const count = chunk.end - Math.max(chunk.at, this.index + 1);
		const undo = this.#model.clearChunk(chunk);
		if (undo) toast.add(`cleared ${count} from ${chunk.label ?? 'your songs'}`, 'success', 6000, { label: 'undo', run: undo, stays: true });
	}
	get canShuffle() {
		return !this.liveStation && canShuffle(this.localMode ? { entries: this.queue, index: this.index } : this.snapshot.state);
	}
	shuffle() {
		if (this.liveStation) return;
		if (this.#jam?.editQueue((items, index) => {
			for (let i = items.length - 1; i > index + 1; i--) {
				const j = index + 1 + Math.floor(Math.random() * (i - index));
				[items[i], items[j]] = [items[j], items[i]];
			}
			return { queue: items, index };
		})) return;
		if (this.privateMode) this.queue = editPrivateQueue(this.queue, this.index, { action: 'shuffle' });
		else this.#model.shuffle();
	}
	cycleRepeat() {
		if (this.liveStation || this.jam) return;
		const repeat = this.repeat === 'off' ? 'all' : this.repeat === 'all' ? 'one' : 'off';
		if (this.privateMode) this.repeat = repeat;
		else { this.#model.setRepeat(repeat); this.#model.save(); }
	}
	save() {
		this.#model.save();
		void this.#model.ensureContinuation();
	}

	/** The track whose audio waits here while another device plays it: silent, and not shown as loading, failed or anywhere. */
	#prepared: Track | undefined;
	async #prepare(track: Track, seconds: number) {
		// a gated track's file comes whole from its artist's host every time: only a press asks for that
		if (this.localMode || this.#embedded || !inUse() || isGatedTrack(track)) return;
		const same = (other: Track | undefined) => other?.record.uri === track.record.uri;
		if (!same(this.#prepared)) {
			const here = same(this.#mediaTrack) && !this.#audio?.error;
			const load = here || this.#loadMedia(track, signal => playbackSource(track, signal), true, true);
			this.#prepared = track; // after the load let go of what was here
			if (await load !== true) return;
			await this.#ready().catch(() => {});
		}
		const audio = this.#audio;
		if (!same(this.#prepared) || !audio || !this.#lengthKnown() || audio.seeking || Math.abs(audio.currentTime - seconds) < 0.25) return;
		this.#listening.discontinue(this.#token);
		audio.currentTime = seconds;
	}
	/** Whether the audio waiting here is this track's: from now on it is the player's own. */
	#takePrepared(track: Track | undefined) {
		const prepared = this.#prepared;
		if (!track || !prepared || prepared.record.uri !== track.record.uri
			|| this.#mediaTrack?.record.uri !== track.record.uri || !this.#lengthKnown() || this.#audio?.error) return false;
		this.#token = this.#listening.begin(track.id, crypto.randomUUID(), track.metadata.duration_seconds);
		this.loading = true;
		this.error = undefined;
		tracePlayback('load', { track: track.id, prepared: true });
		tracePlayback('media ready');
		this.#showPrepared();
		return true;
	}
	/** The audio that waited here is what plays now. */
	#showPrepared() {
		if (!this.#prepared) return;
		this.#prepared = undefined;
		this.#observe();
	}

	#observe() {
		const audio = this.#audio;
		if (!audio) return;
		if (!this.#prepared && !this.#pickUp.active) {
			// on its way to a new place, WebKit can still say the old one
			if (!this.#early && !audio.seeking) this.time = audio.currentTime;
			this.length = Number.isFinite(audio.duration) ? audio.duration : 0;
		}
		this.playing = !audio.paused && !audio.ended;
		const play = this.#listening.observe(this.#token, {
			positionSeconds: audio.currentTime,
			durationSeconds: Number.isFinite(audio.duration) ? audio.duration : 0,
			playing: this.playing,
			buffering: audio.readyState < 3,
			monotonicMs: performance.now(),
			playbackRate: audio.playbackRate
		});
		if (play) this.#outbox?.enqueue(play);
		if (play && !this.#embedded && this.#mediaTrack) void scrobble(this.#mediaTrack, play);
		if (!this.#embedded && !this.#liveBroadcast) showNowPlaying(this.#mediaTrack, this.playing, audio.currentTime);
		this.#jam?.observe();
	}

	#audioElement() {
		this.#embedAnalysis?.activate();
		if (this.#audio) return this.#audio;
		const audio = new Audio();
		// a tab that isn't playing gets its song ready and lets go of the download: Chrome's tabs share one connection to
		// plyr.fm, and three songs held half read fill it, so not even a page gets through
		audio.preload = 'metadata';
		audio.addEventListener('seeking', () => { this.#embedDiscontinuity++; });
		audio.volume = this.volume;
		const observe = () => this.#observe();
		for (const event of ['timeupdate', 'durationchange', 'play', 'pause', 'playing', 'waiting', 'ended']) {
			audio.addEventListener(event, observe);
		}
		audio.addEventListener('playing', () => { tracePlayback('started'); this.#liveReconnects = 0; this.#seekToStart(); this.#wantsPlay = false; this.#broken = undefined; this.loading = false; this.error = undefined; this.#updateMediaStatus(); });
		audio.addEventListener('play', () => { audio.preload = 'auto'; this.#sounding = !audio.paused; });
		audio.addEventListener('pause', () => {
			audio.preload = 'metadata';
			const outside = this.#sounding && audio.paused && !audio.ended;
			this.#sounding = false;
			if (outside) this.#pausedOutside();
			this.#updateMediaStatus();
		});
		audio.addEventListener('waiting', () => { if (!audio.paused) this.loading = true; });
		audio.addEventListener('loadedmetadata', () => { if (!this.#prepared && !this.liveStation) tracePlayback('media ready'); });
		audio.addEventListener('timeupdate', () => this.#setMediaPosition(audio));
		audio.addEventListener('seeked', () => { this.#listening.settle(this.#token); this.#setMediaPosition(audio); });
		audio.addEventListener('error', () => { if (this.#embedAnalysis?.corsLoading || this.#liveBroadcast && this.#reconnectBroadcast()) return; if (this.#prepared) { this.#pause(); return; } if (!this.#pickUp.active) void this.#broke(audio); });
		audio.addEventListener('ended', () => {
			if (this.liveStation) { if (!(this.#liveBroadcast && this.#reconnectBroadcast())) this.loading = this.liveListening; return; }
			if (this.jam) { this.#jam?.ended(); return; }
			if ((this.privateMode || !this.snapshot.remote) && this.repeat === 'one') { this.#repeatTrack(); return; }
			if (this.privateMode || this.#embedded) void this.next();
			else void this.#model.next(false);
		});
		this.#audio = audio;
		return audio;
	}

	/** The song wouldn't load, or its audio stopped coming partway: its track may have moved, and then the queue follows it. */
	async #broke(audio: HTMLAudioElement) {
		const source = this.#audioSource;
		const wanted = this.#sounding || this.#wantsPlay;
		this.#pause(); // a failed element still counts as playing until it's paused
		this.loading = false;
		if (!audio.src) return;
		tracePlayback('load failed', { error: audio.error?.code });
		if (wanted && !this.localMode && !this.#embedded && !this.jam && !this.liveStation) {
			this.loading = true;
			if (source && /^https?:/.test(audio.currentSrc)) return this.#goOnWith(audio, source);
			if (this.#lengthKnown() && (await this.#model.brokeOff(audio.currentTime) || source !== this.#audioSource)) return;
			this.loading = false;
		}
		this.error = 'could not load this audio';
	}

	/** The connection dropped partway through a song, or before its first sound: once the audio can be had again, it goes on from where it broke off. */
	async #goOnWith(audio: HTMLAudioElement, source: AbortController) {
		const track = this.#mediaTrack;
		if (!track) return;
		const broken = this.#broken = { source, seconds: audio.currentTime }, started = broken.seconds > 0;
		const here = () => source === this.#audioSource && !source.signal.aborted && !this.jam && !this.liveStation;
		this.#wantsPlay = true;
		tracePlayback('broke off', { position: broken.seconds });
		// asked beside the tries: with the connection gone the answer can take half a minute
		if (started) void this.#model.brokeOff(broken.seconds).then(followed => { if (followed && this.#broken === broken) this.#pickUp.stop(); });
		const giveUp = () => { if (here()) { this.#wantsPlay = false; this.loading = false; this.error = 'could not load this audio'; } };
		let refused = 0;
		await this.#pickUp.start(track.id, broken.seconds, {
			wanted: () => here() && this.#wantsPlay,
			waiting: () => { if (here()) { this.loading = true; this.error = undefined; this.time = broken.seconds; } },
			load: async () => {
				this.#listening.discontinue(this.#token);
				audio.load();
				const loaded = await this.#ready().then(() => true, () => false);
				if (here() && loaded) return 'ready';
				// it's the file and not the connection: waiting longer won't help
				if (here() && !started && await answers(audio.currentSrc) && ++refused > 1 && this.#wantsPlay) { giveUp(); return 'said'; }
				return here() ? 'failed' : 'superseded';
			},
			resume: async () => {
				tracePlayback('picked up', { position: broken.seconds });
				audio.currentTime = broken.seconds;
				this.#playMedia();
			},
			giveUp,
			dropped: () => { if (here()) this.loading = false; }
		});
	}

	#repeatTrack() {
		const track = this.#mediaTrack;
		if (!track) return;
		if (!this.privateMode) this.#token = this.#listening.begin(track.id, crypto.randomUUID(), track.metadata.duration_seconds);
		this.#setPosition(0);
		this.#playMedia();
	}

	/** Lets go of the current audio: its source, its play count and the embed's view of it. */
	#dropMedia() {
		this.#prepared = undefined;
		this.#detachMedia();
		this.#mediaTrack = undefined;
		this.#embedInstance = crypto.randomUUID();
		this.#embedDiscontinuity++;
		this.#listening.stop();
	}

	#detachMedia() {
		this.#embedAnalysis?.reset();
		this.#audioSource?.abort();
		if (this.#audio?.hasAttribute('src')) {
			this.#pause();
			this.#audio.removeAttribute('src');
			this.#audio.load();
		}
		this.#releaseMedia?.();
		this.#releaseMedia = undefined;
	}

	async #load(tracks: Track[], index: number) {
		const track = tracks[index];
		if (!track || this.liveStation || this.privateMode !== isPrivateTrack(track)) return false;
		if (this.privateMode && !privateLibrary.ownsPrivateTrack(track, auth.getAuth().did)) return false;
		// a gated track next in line is resolved now, so advancing to it only fetches its audio
		const after = tracks[index + 1];
		if (after) void readyTrack(after);
		return this.#loadMedia(track, signal => playbackSource(track, signal, () => { if (!signal.aborted) this.preparing = true; }), !this.privateMode);
	}

	async #loadMedia(track: Track, resolve: (signal: AbortSignal) => Promise<AudioSource>, count: boolean, quietly = false) {
		if (!quietly && this.#startAt?.uri !== track.record.uri) this.#startAt = undefined;
		const audio = this.#audioElement();
		this.#dropMedia();
		const source = new AbortController();
		this.#audioSource = source;
		if (!quietly) {
			this.time = 0;
			this.length = 0;
			this.loading = true;
			this.error = undefined;
			this.preparing = false;
		}
		let media: AudioSource | undefined;
		const started = performance.now();
		const step: typeof tracePlayback = (event, fields) => { if (!quietly && !this.liveStation) tracePlayback(event, fields); };
		step('load', { track: isPrivateTrack(track) ? 'private' : track.id });
		try {
			try { media = await this.#lookUp(resolve, source.signal, count && !quietly); }
			finally { if (this.#audioSource === source) this.preparing = false; }
			source.signal.throwIfAborted();
			this.#releaseMedia = media.release;
			step('availability', { host: urlHost(media.url) });
			if (this.#embedAnalysis) await this.#embedAnalysis.load(audio, media.url, source.signal);
			else if (media.attach) media.attach(audio);
			else audio.src = media.url;
			source.signal.throwIfAborted();
			this.#mediaTrack = track;
			step('source attached');
			if (isGatedTrack(track) && !isPrivateTrack(track)) timeGatedStart(audio, track, started, source.signal);
			if (count) this.#token = this.#listening.begin(track.id, crypto.randomUUID(), track.metadata.duration_seconds);
			this.#describeMedia(track);
			return true;
		} catch (error) {
			if (source.signal.aborted) media?.release?.();
			else if (quietly) this.#detachMedia();
			else {
				step('load failed', { error: error instanceof Error ? error.name : 'unknown' });
				this.#startAt = undefined;
				this.#detachMedia();
				if (isPrivateTrack(track) && await this.#playListed(track)) return false;
				if (this.#audioSource !== source) return false;
				this.loading = false;
				if (count && notThere(error) && !this.liveStation) return 'gone';
				this.error = sayFailure(error, 'could not load this audio');
			}
			return false;
		}
	}

	/** Asks where a song's audio is. With no connection to ask over, it asks again for a while; whoever wanted the song still decides if it plays. */
	async #lookUp(resolve: (signal: AbortSignal) => Promise<AudioSource>, signal: AbortSignal, patient: boolean) {
		const until = performance.now() + 45_000; // one try can take half a minute itself
		for (const delay of patient ? PICK_UP_DELAYS_MS : []) {
			try { return await resolve(signal); }
			catch (error) {
				const unreachable = noAnswer(error) || error instanceof ApiError && error.status === 0;
				if (!unreachable || signal.aborted || performance.now() + delay > until || this.localMode || this.#embedded || this.jam || this.liveStation) throw error;
			}
			await connectionOr(delay, signal);
			signal.throwIfAborted();
		}
		return resolve(signal);
	}

	/** WebKit can say a track has loaded while its length is still 0; moved then, it forgets the place or loads broken */
	#lengthKnown() {
		return !!this.#audio?.readyState && (this.#liveBroadcast || this.#audio.duration > 0);
	}
	#ready(): Promise<void> {
		const audio = this.#audio;
		const signal = this.#audioSource?.signal;
		if (!audio?.src || !signal || signal.aborted) return Promise.reject(new Error('audio changed while loading'));
		if (this.#lengthKnown()) return Promise.resolve();
		return new Promise((resolve, reject) => {
			const events = new AbortController();
			let look: ReturnType<typeof setTimeout> | undefined, looks = 0;
			const finish = (error?: string) => {
				clearTimeout(timer);
				clearTimeout(look);
				events.abort();
				if (error) reject(new Error(error));
				else resolve();
			};
			const timer = setTimeout(() => finish('audio took too long to load'), 15_000);
			// no event says when the length comes in later, so look for it, for a second at most
			const loaded = () => {
				if (this.#lengthKnown() || ++looks > 20) finish();
				else look = setTimeout(loaded, 50);
			};
			if (audio.readyState) loaded();
			else audio.addEventListener('loadedmetadata', loaded, { signal: events.signal });
			audio.addEventListener('error', () => finish('could not load this audio'), { signal: events.signal });
			signal.addEventListener('abort', () => finish('audio changed while loading'), { signal: events.signal });
		});
	}

	/** playing, and nothing here has asked it to stop */
	#sounding = false;
	#pause() {
		this.#sounding = false;
		this.#pickUp.stop();
		this.#audio?.pause();
	}

	/** Headphones came out, a call came in, another app took the sound: the queue hears about it, or it would start itself again. */
	#pausedOutside() {
		if (this.jam) return;
		if (this.liveStation) { this.setRadioListening(false); return; }
		this.#wantsPlay = false;
		if (this.localMode || !this.#model.ownsOutput()) return;
		this.#model.checkpoint();
		this.#model.command({ action: 'pause' });
	}

	#playMedia() {
		this.#showPrepared();
		this.#embedAnalysis?.activate();
		const audio = this.#audio;
		if (!audio?.src || !this.#mediaTrack) return;
		if (audio.error) { // a failed element refuses every play until its source is loaded again
			const at = this.#broken && this.#broken.source === this.#audioSource ? this.#broken.seconds : audio.currentTime;
			audio.load();
			audio.currentTime = at;
			this.loading = true;
			this.error = undefined;
		}
		const source = this.#audioSource;
		const playing = this.#startAt ? this.#ready().then(() => {
			source?.signal.throwIfAborted();
			this.#seekToStart();
			return audio.play();
		}) : audio.play();
		void playing.catch((cause: unknown) => {
			if (source?.signal.aborted || (this.liveStation && !this.liveListening) || this.#pickUp.active) return;
			this.loading = false;
			if (!this.liveStation && cause instanceof DOMException && cause.name === 'AbortError') return; // paused before it started
			if (this.liveStation) this.liveListening = false;
			this.error = 'could not start playback. press play to try again.';
		});
	}
	#seekToStart() {
		const at = this.#startAt;
		if (!at || at.uri !== this.#mediaTrack?.record.uri) return;
		this.#startAt = undefined;
		this.seek(at.seconds);
	}
	async #seekMedia(position: number) {
		this.#showPrepared();
		// broken off: it starts there once its connection is back
		await this.#ready().catch(error => { if (!this.#pickUp.active) throw error; });
		this.#setPosition(position);
	}
	#early: { position: number } | undefined;
	#setPosition(position: number, ready = this.#lengthKnown()) {
		if (!this.#audio?.src) return;
		if (this.#pickUp.active && this.#broken) { this.#broken.seconds = this.time = position; return; } // it goes on from there
		const early = this.#early = ready ? undefined : { position };
		if (early) void this.#ready().then(() => { if (this.#early === early) this.#setPosition(position, true); }, () => { if (this.#early === early) this.#early = undefined; });
		else if (Math.abs(this.#audio.currentTime - position) > 0.001) {
			this.#listening.discontinue(this.#token);
			this.#audio.currentTime = position;
		}
		this.time = position;
		this.#model.checkpoint(position);
	}
	#describeMedia(track: Track) {
		if (!navigator.mediaSession || typeof MediaMetadata === 'undefined') return;
		navigator.mediaSession.metadata = new MediaMetadata({
			title: track.metadata.title,
			artist: artistName(track),
			album: this.liveStation ? `${this.liveStation.label} radio` : track.metadata.album ?? '',
			artwork: nowPlayingArtwork(trackArtwork(track))
		});
	}
	#updateMediaStatus() {
		if (navigator.mediaSession) navigator.mediaSession.playbackState = this.playing ? 'playing' : 'paused';
	}
	#clearMediaSession() {
		const session = navigator.mediaSession;
		if (!session) return;
		session.metadata = null;
		session.playbackState = 'none';
		try { session.setPositionState(); } catch {}
	}

	#setMediaPosition(audio: HTMLAudioElement) {
		const duration = audio.duration;
		if (this.liveStation) return;
		if (!Number.isFinite(duration) || duration <= 0 || !navigator.mediaSession) return;
		try {
			navigator.mediaSession.setPositionState({
				duration,
				position: Math.max(0, Math.min(duration, audio.currentTime)),
				playbackRate: audio.playbackRate
			});
		} catch {}
	}
	#setMediaSession(liveOnly = false) {
		const session = navigator.mediaSession;
		if (!session) return;
		const handlers: Partial<Record<MediaSessionAction, MediaSessionActionHandler>> = {
			play: () => { if (!this.playing) this.toggle(); },
			pause: () => { if (this.playing) this.toggle(); },
			previoustrack: () => this.previous(),
			nexttrack: () => { void this.next(); },
			seekto: event => { if (event.seekTime !== undefined) this.seek(event.seekTime); },
			seekforward: event => this.seek(this.position + (event.seekOffset ?? 10)),
			seekbackward: event => this.seek(this.position - (event.seekOffset ?? 10))
		};
		const actions = Object.keys(handlers) as MediaSessionAction[];
		for (const action of actions) {
			try { session.setActionHandler(action, liveOnly && action !== 'play' && action !== 'pause' ? null : handlers[action] ?? null); } catch {}
		}
		return () => {
			for (const action of actions) {
				try { session.setActionHandler(action, null); } catch {}
			}
			session.metadata = null;
			session.playbackState = 'none';
			try { session.setPositionState(); } catch {}
		};
	}
}

export const player = new Player();
