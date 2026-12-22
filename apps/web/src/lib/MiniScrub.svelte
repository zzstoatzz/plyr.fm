<script lang="ts">
	import { player } from './player.svelte';
	import { clock } from './tracks';

	// The phone mini player's progress: a soft accent wash filling the pill. A sideways drag anywhere on the player scrubs; taps and vertical swipes don't.
	let lip: HTMLDivElement | undefined = $state();
	let dragging: number | undefined = $state();
	const enabled = $derived(player.duration > 0 && player.canSeek);
	const position = $derived(dragging ?? player.position);
	const fill = $derived(player.duration ? Math.min(100, Math.max(0, position / player.duration * 100)) : 0);
	let cancel = () => { dragging = undefined; };

	// A track change or lost seek permission mid-drag drops the drag instead of seeking the old position.
	$effect(() => {
		void player.current;
		if (!enabled) cancel();
		return () => cancel();
	});

	$effect(() => {
		const surface = lip?.parentElement;
		if (!surface) return;
		const phone = matchMedia('(max-width: 720px)');
		let start: { x: number; y: number; id: number } | undefined;
		let dragged = false;
		const at = (x: number) => {
			const box = lip!.getBoundingClientRect();
			return Math.max(0, Math.min(1, (x - box.left) / box.width)) * player.duration;
		};
		const down = (event: PointerEvent) => {
			dragged = false;
			if (!enabled || !phone.matches || !event.isPrimary || event.button > 0) return;
			start = { x: event.clientX, y: event.clientY, id: event.pointerId };
		};
		const move = (event: PointerEvent) => {
			if (!start || event.pointerId !== start.id) return;
			if (event.buttons === 0) { cancel(); return; }
			if (dragging === undefined) {
				const across = Math.abs(event.clientX - start.x), vertical = Math.abs(event.clientY - start.y);
				if (vertical > 10 && vertical >= across) { start = undefined; return; }
				if (across < 8 || across < vertical * 1.5) return;
				surface.setPointerCapture(event.pointerId);
			}
			event.preventDefault();
			dragging = at(event.clientX);
		};
		const up = (event: PointerEvent) => {
			if (!start || event.pointerId !== start.id) return;
			if (dragging !== undefined) { player.seek(dragging); dragged = true; }
			dragging = undefined;
			start = undefined;
		};
		// The drag ends where it started on a button; that release isn't a tap.
		const click = (event: MouseEvent) => { if (!dragged) return; dragged = false; event.preventDefault(); event.stopPropagation(); };
		cancel = () => { dragging = undefined; start = undefined; };
		// Touch pointers start captured by the touched button; moving the capture to the player fires that button's loss on the way down, which isn't ours.
		const lost = (event: PointerEvent) => { if (event.target === surface) cancel(); };
		surface.addEventListener('pointerdown', down, true);
		surface.addEventListener('pointermove', move, true);
		surface.addEventListener('pointerup', up, true);
		surface.addEventListener('pointercancel', cancel, true);
		surface.addEventListener('lostpointercapture', lost, true);
		surface.addEventListener('click', click, true);
		return () => {
			cancel();
			surface.removeEventListener('pointerdown', down, true);
			surface.removeEventListener('pointermove', move, true);
			surface.removeEventListener('pointerup', up, true);
			surface.removeEventListener('pointercancel', cancel, true);
			surface.removeEventListener('lostpointercapture', lost, true);
			surface.removeEventListener('click', click, true);
		};
	});
</script>

<div class="lip" bind:this={lip} class:dragging={dragging !== undefined} style:--fill={`${fill}%`}>
	<span class="wash" aria-hidden="true"></span>
	{#if dragging !== undefined}
		<span class="head" aria-hidden="true"></span>
		<span class="bubble" aria-hidden="true">{clock(dragging)}</span>
	{/if}
	<input type="range" aria-label="Playback position" min="0" max={player.duration || 1} step="0.01" value={Math.min(position, player.duration)} disabled={!enabled}
		oninput={event => { dragging = event.currentTarget.valueAsNumber; }}
		onchange={event => { player.seek(event.currentTarget.valueAsNumber); dragging = undefined; }}
		onblur={() => { dragging = undefined; }} />
</div>

<style>
	.lip { display: none; position: absolute; inset: -1px; border-radius: inherit; pointer-events: none; z-index: 2; }
	/* the front of the wash fades out rather than ending in a hard line */
	.wash { position: absolute; inset: 0; border-radius: inherit; background: linear-gradient(90deg,
		color-mix(in srgb, var(--accent) 11%, transparent) 0,
		color-mix(in srgb, var(--accent) 19%, transparent) calc(var(--fill) - 2rem),
		color-mix(in srgb, var(--accent) 0%, transparent) calc(var(--fill) + 1rem)); }
	.dragging .wash, .lip:has(input:focus-visible) .wash { background: linear-gradient(90deg,
		color-mix(in srgb, var(--accent) 15%, transparent) 0,
		color-mix(in srgb, var(--accent) 28%, transparent) calc(var(--fill) - 1px),
		color-mix(in srgb, var(--accent) 0%, transparent) calc(var(--fill) + 1.25rem)); }
	.head { position: absolute; top: 0.45rem; bottom: 0.45rem; left: var(--fill); width: 2px; margin-left: -1px; border-radius: 2px; background: var(--accent); }
	.bubble { position: absolute; top: -2.4rem; left: clamp(1.5rem, var(--fill), calc(100% - 1.5rem)); transform: translateX(-50%); padding: 0.2rem 0.55rem; border-radius: 999px;
		background: var(--text); color: var(--surface); font-size: var(--t-12-8); font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1.3; white-space: nowrap; box-shadow: 0 0.25rem 0.8rem rgb(0 0 0 / 0.25); }
	input { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
	@media (max-width: 720px) { .lip { display: block; } :global([data-testid='player-dock']:has(> .lip)) { touch-action: pan-y; } }
</style>
