<script lang="ts">
	import { PlainError } from '@plyr/next-core/plain-error';
	import { lookupStalled } from '@plyr/next-core/host-lookup';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { onMount, untrack } from 'svelte';
	import { JamAccessDenied, JamNotStarted, parseJamTrackSnapshot, type InitialJam } from '@plyr/next-core/jam-space';
	import { api } from '$lib/api';
	import { auth, login } from '$lib/auth';
	import { jamRoomPath, parseJamRoom } from '$lib/jam-room';
	import { audioDuration } from '$lib/media/file-duration';
	import { playbackSource } from '$lib/media/playback-source';
	import { player } from '$lib/player.svelte';
	import JamPanel from '$lib/jam/JamPanel.svelte';
	import Loading from '$lib/ui/Loading.svelte';

	let account = $state.raw(auth.getAuth());
	let busy = $state(false);
	let failure = $state('');
	const room = $derived(parseJamRoom(page.params.room ?? ''));
	const link = $derived(room ? jamRoomPath(room.host, room.key) : '/');
	const joinAfterLogin = $derived(page.url.searchParams.get('join') === '1');
	const loginReturn = $derived(link + '?join=1');
	const host = $derived(!!room && room.host === account.did);
	const currentJam = $derived(player.jam && player.jam.host === room?.host && player.jam.key === room.key ? player.jam : undefined);
	onMount(() => auth.subscribe(() => { account = auth.getAuth(); }));
	$effect(() => {
		if (!room || !account.did || !account.jamSpace || !joinAfterLogin || busy) return;
		untrack(() => {
			const url = new URL(page.url);
			const slug = page.params.room;
			const agent = account.agent;
			url.searchParams.delete('join');
			void goto(url, { replaceState: true, keepFocus: true, noScroll: true }).then(() => {
				if (page.params.room === slug && account.agent === agent && !host && !currentJam) void enter();
			}, () => {});
		});
	});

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
				if (error instanceof JamNotStarted) failure = 'the host hasn’t started this jam yet.';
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
				const admit = async () => {
					checkAccount();
					try { return await joinJam({ agent }, activeRoom.host, activeRoom.key); }
					catch (error) { if (!recover || !(error instanceof JamNotStarted)) throw error; }
					const fallback = await recover();
					checkAccount();
					return joinJam({ agent }, activeRoom.host, activeRoom.key, fallback);
				};
				let admission = did === activeRoom.host ? undefined : await admit();
				return player.joinJam(activeRoom, async () => {
					const ticket = admission;
					admission = undefined;
					return ticket ?? admit();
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
				return { queue: [ref], index: 0, playing: snapshot.playing, positionMs: Math.min(ref.durationMs, snapshot.positionMs) };
			});
		}, 'couldn’t join the jam. try again.');
	}
</script>

<svelte:head><title>jam room · plyr.fm</title></svelte:head>

<section class="page-content jam">
	<h1>jam room</h1>
	{#if !room}
		<p role="alert">this jam link doesn't work. ask whoever sent it for a new one.</p>
		<a class="text-button" href={resolve('/')}>go home</a>
	{:else if !account.ready}
		<Loading label="checking sign-in" inline />
	{:else if !account.did}
		<a class="hero-pill primary" href={'/login?return_to=' + encodeURIComponent(loginReturn)}>sign in to join</a>
	{:else if !account.jamSpace}
		<p>allow plyr.fm to create and join jams with this account.</p>
		<button class="hero-pill primary" type="button" disabled={busy} onclick={() => run(async () => {
			if (account.did) await login(account.did, false, joinAfterLogin ? loginReturn : link);
		}, 'couldn’t open sign-in. try again.')}>allow jams</button>
	{:else if !currentJam}
		<button class="hero-pill primary" type="button" disabled={busy} onclick={enter}>{busy ? 'joining jam…' : 'join jam'}</button>
	{:else}
		<p role="status">{currentJam.phase === 'connected' ? 'jam is live' : currentJam.phase === 'reconnecting' ? 'reconnecting to the jam…' : 'connecting to the jam…'}</p>
		{#if currentJam.state?.playing && !player.playing && !player.loading}
			<button class="hero-pill primary" type="button" onclick={() => player.jamCommand({ action: 'play' })}>play audio on this device</button>
		{/if}
		<div class="panel"><JamPanel /></div>
		{#if currentJam.error}<p role="alert">{currentJam.error}</p>{/if}
	{/if}
	{#if failure}<p role="alert">{failure}</p>{/if}
</section>

<style>
	.jam { display: grid; justify-items: start; gap: 1rem; }
	.panel { width: min(100%, 26rem); }
</style>
