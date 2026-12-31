<script lang="ts">
	import { PlainError } from '@plyr/next-core/plain-error';
	import { lookupStalled } from '@plyr/next-core/host-lookup';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { onMount, untrack } from 'svelte';
	import { JamAccessDenied, JamNotStarted, parseJamTrackSnapshot, type InitialJam } from '@plyr/next-core/jam-space';
	import { NEW_JAMS_RECORD } from '@plyr/next-core/jam-records';
	import { api } from '$lib/api';
	import { auth, login } from '$lib/auth';
	import { jamRoomPath, parseJamRoom } from '$lib/jam-room';
	import { audioDuration } from '$lib/media/file-duration';
	import { playbackSource } from '$lib/media/playback-source';
	import { player } from '$lib/player.svelte';
	import JamLive from '$lib/jam/JamLive.svelte';
	import JamInvite from '$lib/jam/JamInvite.svelte';
	import { faces } from '$lib/account/faces.svelte';
	import { JamEnded, listening, type JamPeople } from '@plyr/next-core/jam-connection';
	import type { Track } from '@plyr/next-core/api';
	import Loading from '$lib/ui/Loading.svelte';
	import PageTitle from '$lib/ui/PageTitle.svelte';

	let account = $state.raw(auth.getAuth());
	let busy = $state(false);
	let failure = $state('');
	const room = $derived(parseJamRoom(page.params.room ?? ''));
	const link = $derived(room ? jamRoomPath(room.host, room.key) : '/');
	const joinAfterLogin = $derived(page.url.searchParams.get('join') === '1');
	const loginReturn = $derived(link + '?join=1');
	const allowed = $derived(account.jamSpace && (account.jamRecords || !NEW_JAMS_RECORD));
	const host = $derived(!!room && room.host === account.did);
	const currentJam = $derived(player.jam && player.jam.host === room?.host && player.jam.key === room.key ? player.jam : undefined);
	const hostName = $derived(room ? faces[room.host]?.name : undefined);
	let door = $state.raw<{ here: JamPeople; now?: Track }>();
	let over = $state(false), uninvited = $state(false);
	const line = $derived(over ? 'the music stopped and everyone went home.'
		: account.ready && account.did && !allowed ? account.jamSpace ? 'let plyr.fm save the songs you add, so everyone sees who picked them.' : 'let plyr.fm join jams with this account first.'
		: uninvited ? `this account isn’t invited yet. ask ${hostName ?? 'the host'} to let you in.`
		: !door ? 'listen along together on plyr.fm'
		: listening(door.here) > 1 ? `${listening(door.here)} people are listening together`
		: listening(door.here) === 1 ? 'come and listen along' : 'nobody’s in here right now.');
	// someone the host let in sees who's there and what's on before they join, kept up to date while they decide
	$effect(() => {
		const at = room, { did, agent, jamSpace } = account;
		door = undefined; over = uninvited = false;
		if (!at || !did || !agent || !jamSpace || currentJam || joinAfterLogin) return;
		let left = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const look = async () => {
			try {
				const { atTheDoor } = await import('$lib/jam-space');
				const seen = await atTheDoor({ agent }, at.host, at.key);
				const now = !seen.track ? undefined : door?.now?.id === seen.track ? door.now : await api.track(seen.track).catch(() => undefined);
				if (!left) { door = { here: seen.here, now }; over = uninvited = false; }
			} catch (error) {
				// anything else: the page still says whose jam it is, and joining says what's wrong
				if (left) return;
				if (error instanceof JamEnded) { ended(at.host, error, busy ? '?join=1' : ''); return; }
				if (error instanceof JamNotStarted && !host) { door = undefined; over = true; }
				else if (error instanceof JamAccessDenied) uninvited = true;
			}
			if (!left) timer = setTimeout(() => { if (document.hidden) void waitForIt(); else void look(); }, 15_000);
		};
		const waitForIt = () => new Promise<void>(shown => {
			const seen = () => { if (document.hidden) return; document.removeEventListener('visibilitychange', seen); shown(); };
			document.addEventListener('visibilitychange', seen);
		}).then(() => { if (!left) void look(); });
		void look();
		return () => { left = true; clearTimeout(timer); };
	});
	onMount(() => auth.subscribe(() => { account = auth.getAuth(); }));
	$effect(() => {
		if (!room || !account.did || !allowed || !joinAfterLogin || busy) return;
		untrack(() => {
			const url = new URL(page.url);
			const slug = page.params.room;
			const agent = account.agent;
			// a link alone never starts a host's jam again, but one that's on is theirs to come back to
			const back = player.jamElsewhere?.key === room?.key;
			url.searchParams.delete('join');
			void goto(url, { replaceState: true, keepFocus: true, noScroll: true }).then(() => {
				if (page.params.room === slug && account.agent === agent && (!host || back) && !currentJam) void enter();
			}, () => {});
		});
	});

	/** This jam is over. Its link leads to the one its host started instead. */
	function ended(host: string, { moved }: JamEnded, join = '') {
		if (moved) void follow(host, moved, join);
		else { door = undefined; over = true; }
	}
	const follow = (host: string, key: string, join = '') => goto(jamRoomPath(host, key) + join, { replaceState: true, keepFocus: true, noScroll: true });
	// a host has one jam, so this page goes along with it
	$effect(() => { if (room && player.jam?.host === room.host && player.jam.key !== room.key) void follow(room.host, player.jam.key); });

	async function run(action: (check: () => void) => Promise<void>, errorCopy: string) {
		if (busy) return;
		const initial = { slug: page.params.room, agent: account.agent };
		const check = () => {
			if (page.params.room !== initial.slug || auth.getAuth().agent !== initial.agent) throw new Error('room or account changed.');
		};
		busy = true;
		failure = '';
		try { await action(check); }
		catch (error) {
			if (page.params.room === initial.slug && auth.getAuth().agent === initial.agent) {
				if (error instanceof JamEnded && room) ended(room.host, error, '?join=1');
				else if (error instanceof JamNotStarted) failure = 'the host hasn’t started this jam yet.';
				else if (error instanceof JamAccessDenied) failure = 'check that the host invited this account.';
				else failure = lookupStalled(error)?.message ?? errorCopy;
			}
		} finally { busy = false; }
	}

	async function roomClient(check: () => void) {
		const activeRoom = room;
		const { did, agent } = account;
		if (!activeRoom || !did || !agent) throw new PlainError('sign in to join this jam.');
		const [{ jamSpace, joinJam }, { P256Keypair }] = await Promise.all([import('$lib/jam-space'), import('@atproto/crypto')]);
		check();
		const space = jamSpace(agent, did, activeRoom.host, activeRoom.key, {
			fetch: (url, init) => fetch(url, init),
			keypair: () => P256Keypair.create()
		});
		const checkAccount = () => {
			if (auth.getAuth().agent !== agent) throw new PlainError('account changed.');
		};
		return {
			space,
			async enter(recover?: () => Promise<InitialJam>) {
				const admit = async (named?: (initial: InitialJam) => InitialJam) => {
					checkAccount();
					try { return await joinJam({ agent }, activeRoom.host, activeRoom.key); }
					catch (error) { if (!recover || !named || !(error instanceof JamNotStarted)) throw error; }
					const fallback = await recover();
					checkAccount();
					return joinJam({ agent }, activeRoom.host, activeRoom.key, named(fallback));
				};
				let admission = did === activeRoom.host ? undefined : await admit();
				return player.joinJam(activeRoom, async named => {
					const ticket = admission;
					admission = undefined;
					return ticket ?? admit(named);
				}, check);
			}
		};
	}

	function enter() {
		return run(async check => {
			if (player.privateMode) throw new PlainError('play a public track before joining a jam.');
			const current = player.current;
			const heard = player.length || player.duration;
			if (!room) return;
			const client = await roomClient(check);
			if (!host) { await client.enter(); return; }
			// the service keeps a quiet jam for a day; after that its host brings back the track it was on
			await client.enter(async () => {
				const { jamTrack } = await import('@plyr/next-core/jam-playback');
				const snapshot = parseJamTrackSnapshot(await client.space.read());
				const track = await api.track(snapshot.trackId);
				let ref = jamTrack(track, current?.id === track.id && !player.liveStation ? heard : undefined);
				if (!ref && !track.access.space_uri && !track.access.gate && track.access.visibility !== 'private') {
					const source = await playbackSource(track, AbortSignal.timeout(8000));
					try { ref = jamTrack(track, await audioDuration(source.url)); }
					finally { source.release?.(); }
				}
				if (!ref) throw new PlainError('couldn’t restore the jam’s track.');
				return { queue: [ref], index: 0, playing: snapshot.playing, positionMs: Math.min(ref.durationMs, snapshot.positionMs), recordsVersion: snapshot.recordsVersion };
			});
		}, 'couldn’t join the jam. try again.');
	}
</script>

<PageTitle name={hostName ? `${hostName}’s jam` : 'jam'} />

{#if currentJam}<JamLive jam={currentJam} />
{:else if !room}
<section class="page-content jam">
	<h1>jam</h1>
	<p role="alert">this jam link doesn't work. ask whoever sent it for a new one.</p>
	<a class="text-button" href={resolve('/')}>go home</a>
</section>
{:else}
<JamInvite host={room.host} mine={host} here={door?.here} now={door?.now} {over} {line}>
	{#if over}
		<a class="hero-pill" href={resolve('/(app)/u/[actor]', { actor: room.host })}>{hostName ? `see ${hostName}’s page` : 'see the host’s page'}</a>
	{:else if !account.ready}
		<Loading label="checking sign-in" inline />
	{:else if !account.did}
		<a class="hero-pill primary" href={'/login?return_to=' + encodeURIComponent(loginReturn)}>sign in to join</a>
	{:else if !allowed}
		<button class="hero-pill primary" type="button" disabled={busy} onclick={() => run(async () => {
			if (account.did) await login(account.did, false, host ? link : loginReturn);
		}, 'couldn’t open sign-in. try again.')}>allow jams</button>
		{#if account.jamSpace && !host}<button class="text-button" type="button" disabled={busy} onclick={enter}>{busy ? 'joining…' : 'just listen'}</button>{/if}
	{:else}
		<button class="hero-pill" class:primary={!uninvited} type="button" disabled={busy} onclick={enter}>{busy ? 'joining…' : host ? 'back to your jam' : uninvited ? 'check again' : 'join'}</button>
	{/if}
	{#if failure}<p role="alert">{failure}</p>{/if}
</JamInvite>
{/if}

<style>
	.jam { display: grid; justify-items: start; gap: 1rem; }
</style>
