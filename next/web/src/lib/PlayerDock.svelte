<script lang="ts">
	import { resolve } from '$app/paths';
	import { player } from './player.svelte';
	import { trackArtwork } from '@plyr/next-core/artwork';
	import { artistName, clock } from './tracks';
	import Artwork from './ui/Artwork.svelte';
	import Icon from './ui/Icon.svelte';
	import Transport from './Transport.svelte';
	import Scrub from './Scrub.svelte';
	import MiniScrub from './MiniScrub.svelte';
	import LikeButton from './listening/LikeButton.svelte';
	import PlaybackProblem from './listening/PlaybackProblem.svelte';
	import PlayOn from './PlayOn.svelte';
	import { deviceName } from '@plyr/next-core/device-label';
	import type { DockPull } from './dock-pull';

	let { onQueue, queuePage, pull }: { onQueue: () => void; queuePage: boolean; pull: DockPull } = $props();
	let bar = $state<HTMLElement>();
	let width = $state(0);
	// the phone layout hides the dock's play on button, so the list opens above the bar instead
	const narrow = $derived(width <= 720);
</script>

<svelte:window bind:innerWidth={width} />
{#if player.current}
	<div class="dock" class:elsewhere={!!player.elsewhere} data-testid="player-dock">
		{#if !player.liveStation}<MiniScrub />{/if}
		<div class="song">
			<button type="button" class="open" aria-label="Open now playing" {@attach pull.attach} onclick={event => player.openNowPlaying(event.detail === 0)}></button>
			<span class="cover"><Artwork src={trackArtwork(player.current)} /></span>
			<span class="description">
				<strong class="truncate">{player.current.metadata.title}</strong>
				<span class="subtitle">
					{#if player.error}<span class="error truncate" role="status"><PlaybackProblem message={player.error} track={player.current} /></span>
					{:else if player.liveStation}<span class="truncate">live · {player.liveStation.label} radio</span>
					{:else if player.elsewhere}<span class="truncate">{player.elsewhere.playing ? 'playing' : 'paused'} on {deviceName(player.elsewhere.label)}</span>
					{:else}<a class="artist truncate" href={resolve('/(app)/u/[actor]', { actor: player.current.artist.profile.handle || player.current.artist.did })}>{artistName(player.current)}</a>{/if}
					{#if !player.error && !player.liveStation && !player.elsewhere}<span class="mobile-time" aria-hidden="true">· {clock(player.position)}</span>{/if}
				</span>
			</span>
			{#if !player.liveStation && !player.privateMode}<span class="like">{#key player.current.id}<LikeButton track={player.current} count={false} named />{/key}</span>{/if}
		</div>
		<div class="controls">
			<Transport compact />
			{#if !player.liveStation}<div class="desktop-progress"><Scrub /></div>{/if}
		</div>
		<div class="extras">
			{#if player.liveStation}
				<button type="button" class="icon-button" aria-label="Stop radio" onclick={() => player.stopRadio()}><Icon name="x" /></button>
			{:else}
				{#if player.devices.length > 1 || player.elsewhere}<span class="play-on"><PlayOn anchor={narrow ? bar : undefined} /></span>{/if}
				<button type="button" class="icon-button" aria-label="Queue" class:active={queuePage || player.queueOpen} aria-pressed={queuePage || player.queueOpen} onclick={onQueue}><Icon name="queue" /></button>
			{/if}
			<div class="volume">
				<button type="button" class="icon-button" aria-label={player.volume === 0 ? 'Unmute' : 'Mute'} onclick={() => player.toggleMute()}><Icon name={player.volume === 0 ? 'mute' : 'volume'} size={20} /></button>
				<input type="range" aria-label="Volume" min="0" max="1" step="0.01" value={player.volume} style:--fill={`${player.volume * 100}%`} oninput={event => player.setVolume(event.currentTarget.valueAsNumber)} />
			</div>
		</div>
		{#if player.elsewhere}
			<!-- the sound is on another open device: say which, and offer to bring it here -->
			<div class="bar" data-testid="playing-elsewhere" bind:this={bar}>
				<!-- the label opens the play on list, so a phone, with no room for the dock button, can still send the sound elsewhere -->
				<button type="button" class="where" popovertarget="play-on">
					<Icon name="devices" size={17} />
					<span class="truncate">{player.elsewhere.playing ? 'playing' : 'paused'} on <strong>{deviceName(player.elsewhere.label)}</strong></span>
				</button>
				<button type="button" class="here" onclick={() => player.listenHere()}>listen here</button>
			</div>
		{/if}
	</div>
{/if}

<style>
	.dock.elsewhere { grid-template-rows: minmax(3.2rem, auto) auto; row-gap: 0; padding-bottom: 0; min-height: 0; }
	/* the bar adds its own height to the dock, so everything that clears the dock clears the bar too */
	:global(body:has(.dock.elsewhere)) { --dock: 6rem; }
	.bar { grid-column: 1 / -1; box-sizing: border-box; height: 2rem; display: flex; align-items: center; justify-content: flex-end; gap: 0.75rem; margin: 0.4rem -1.25rem 0; padding: 0 1.5rem; background: var(--accent); color: var(--on-accent); font-size: var(--t-14); }
	.where { display: flex; align-items: center; gap: 0.5rem; min-width: 0; min-height: 2rem; border: 0; padding: 0; background: none; color: inherit; font: inherit; }
	.here { flex: none; border: 1px solid currentColor; border-radius: 999px; background: transparent; color: inherit; padding: 0.1rem 0.75rem; font-size: var(--t-12-8); font-weight: 700; }
	.dock { position: fixed; z-index: 10; inset: auto 0 0; background: var(--surface); border-top: 1px solid var(--line); display: grid; grid-template-columns: minmax(0, 1fr) minmax(12rem, 2fr) minmax(0, 1fr); gap: 1rem; padding: 0.4rem 1.25rem; min-height: var(--dock); align-items: center; }
	.song { position: relative; display: flex; align-items: center; gap: 0.75rem; min-width: 0; }
	.open { position: absolute; inset: 0; background: none; border: 0; padding: 0; border-radius: 0.5rem; }
	.cover, .description { pointer-events: none; }
	.cover { width: 2.75rem; flex: none; border-radius: 0.4rem; }
	/* the text column shrinks below its text's width so a long title or subtitle truncates before the heart instead of running under it */
	.description { display: grid; grid-template-columns: minmax(0, 1fr); min-width: 0; }
	.artist, .like { position: relative; pointer-events: auto; }
	.like { flex: none; color: var(--muted); }
	/* a press that can't make sound says why where the press landed, instead of a dock that sits on play */
	.description .error { color: var(--danger); }
	.subtitle { display: flex; gap: 0.25rem; min-width: 0; }
	.mobile-time { display: none; flex-shrink: 0; font-variant-numeric: tabular-nums; }
	.description span { color: var(--muted); font-size: var(--t-12-8); }
	.controls { min-width: 0; display: flex; align-items: center; gap: 0.8rem; }
	.desktop-progress { flex: 1; min-width: 0; }
	.active { color: var(--accent); }
	/* queue, then the volume at the far edge with room to aim: the slider grows with the dock instead of a fixed stub */
	.extras { display: flex; align-items: center; justify-content: flex-end; gap: clamp(0.75rem, 2vw, 1.5rem); min-width: 0; }
	.volume { display: flex; align-items: center; gap: 0.35rem; flex: 0 1 11rem; min-width: 6.5rem; }
	.volume input { flex: 1; min-width: 0; height: 2rem; }
	@media (max-width: 720px) {
		.mobile-time { display: inline; }
		/* the heart keeps one slot beside play, whatever the text's length */
		.description { flex: 1; }
		.open { touch-action: pan-x; }
		.artist { pointer-events: none; }
		.dock { grid-template-columns: minmax(0, 1fr) auto auto; inset: auto 0.75rem var(--tabs); gap: 0.25rem; padding: 0.3rem 0.75rem; border: 1px solid color-mix(in srgb, var(--line) 80%, transparent); border-radius: 1.25rem; background: color-mix(in srgb, var(--surface) 78%, transparent); -webkit-backdrop-filter: blur(22px) saturate(1.7); backdrop-filter: blur(22px) saturate(1.7); box-shadow: 0 0.5rem 1.5rem rgb(0 0 0 / 0.14); }
		.volume, .desktop-progress { display: none; }
		.bar { margin: 0.3rem -0.75rem 0; padding: 0 0.9rem; justify-content: space-between; border-radius: 0 0 1.2rem 1.2rem; }
		.play-on :global(.opener) { display: none; }
		/* the scrub wash covers the pill's player row, not the bar under it */
		.dock.elsewhere :global(.lip) { inset: -1px -1px 2.3rem; }
	}
	/* a narrow pill (a small phone, or larger text in settings) gives up the cover, then the heart, before the title gets too
	   thin to read: the dock is the container, so these follow its width in rem whatever the text size */
	.dock { container: dock / inline-size; }
	@container dock (max-width: 21rem) { .cover { display: none; } }
	@container dock (max-width: 18rem) { .like { display: none; } }
</style>
