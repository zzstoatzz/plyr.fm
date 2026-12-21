<script lang="ts">
	import { isHandheld } from '@plyr/next-core/device-label';
	import { playOnRows } from '@plyr/next-core/play-on';
	import { player } from './player.svelte';
	import Icon from './ui/Icon.svelte';

	// the "play on" list: every open plyr.fm on this account, and a press moves the sound there
	// the dock button and the bar on a phone both open it; `anchor` is whichever was pressed
	let { anchor }: { anchor?: HTMLElement } = $props();
	let button = $state<HTMLButtonElement>();
	let list = $state<HTMLDivElement>();
	let open = $state(false);

	const rows = $derived(playOnRows(player.devices, { clientId: player.clientId, holder: player.holder, playing: player.elsewhere ? player.elsewhere.playing : player.playing, self: 'this browser' })
		.map(row => ({ ...row, detail: row.holds ? (row.playing ? 'playing' : 'paused') : row.here ? row.label : 'open, not playing' })));

	function place(event: ToggleEvent) {
		const from = anchor ?? button;
		if (event.newState !== 'open' || !from || !list) return;
		const at = from.getBoundingClientRect();
		list.style.right = `${Math.max(8, innerWidth - at.right)}px`;
		list.style.bottom = `${innerHeight - at.top + 8}px`;
	}
	function choose(clientId: string) {
		player.playOn(clientId);
		list?.hidePopover();
	}
</script>

<button bind:this={button} type="button" class="icon-button opener" class:active={!!player.elsewhere} aria-label="Play on another device" popovertarget="play-on" aria-expanded={open}><Icon name="devices" /></button>
<div bind:this={list} id="play-on" class="play-on" popover="auto" onbeforetoggle={place} ontoggle={event => { open = event.newState === 'open'; }}>
	<p class="heading">play on</p>
	{#each rows as row (row.connectionId)}
		<button type="button" class="device" class:holds={row.holds} aria-current={row.holds ? 'true' : undefined} aria-label={`play on ${row.name}, ${row.detail}`} onclick={() => choose(row.clientId)}>
			<Icon name={isHandheld(row.label) ? 'phone' : 'laptop'} />
			<span class="text"><strong class="truncate">{row.name}</strong>{#if row.detail}<span class="truncate">{row.detail}</span>{/if}</span>
			{#if row.holds}<Icon name="wave" size={18} />{/if}
		</button>
	{/each}
</div>

<style>
	.active { color: var(--accent); }
	.play-on { position: fixed; inset: auto; width: min(19rem, calc(100vw - 1rem)); margin: 0; padding: 0.4rem; box-sizing: border-box; background: var(--surface); color: var(--text); border: 1px solid var(--line); border-radius: 1rem; box-shadow: 0 1rem 2.5rem rgb(0 0 0 / 0.3); }
	.heading { margin: 0; padding: 0.35rem 0.6rem 0.5rem; color: var(--muted); font-size: var(--t-12-8); }
	.device { display: flex; align-items: center; gap: 0.75rem; width: 100%; padding: 0.6rem 0.5rem; border: 0; border-radius: 0.7rem; background: transparent; color: var(--text); text-align: left; }
	.device:hover { background: var(--hover); }
	.device.holds { color: var(--accent); background: color-mix(in srgb, var(--accent) 14%, transparent); }
	.text { flex: 1; display: grid; min-width: 0; }
	.text span { color: var(--muted); font-size: var(--t-12-8); }
	.holds .text span { color: inherit; }
</style>
