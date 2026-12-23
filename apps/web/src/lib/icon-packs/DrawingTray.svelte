<script lang="ts">
	import { onMount } from 'svelte';
	import { accountDoodles, doodleImage, DOODL, DOODL_PAD, exploreDoodles, hasDoodlePad, PLYR_DID, settleDoodle, type Doodle, type FreshDoodle } from '@plyr/next-core/icon-packs';
	import { sayFailure } from '@plyr/next-core/plain-error';
	import Icon from '$lib/ui/Icon.svelte';
	import Loading from '$lib/ui/Loading.svelte';
	import LoadMore from '$lib/ui/LoadMore.svelte';
	import type { SwappableIcon } from '@plyr/next-core/icons';
	import { faces, lookUp } from '$lib/account/faces.svelte';

	/** any drawing in doodl, or a new one from doodl's own pad */
	let { did, slot, current, onpick, onreset }: { did: string | null; slot: SwappableIcon; current?: Doodle | FreshDoodle; onpick: (doodle: Doodle | FreshDoodle) => void; onreset: () => void } = $props();
	type Shelf = 'yours' | 'plyr.fm' | 'everyone';
	const shelves = $derived<Shelf[]>(did ? ['yours', 'everyone', 'plyr.fm'] : ['everyone', 'plyr.fm']);
	let shelf = $state<Shelf>('everyone');
	let doodles = $state.raw<Doodle[]>([]);
	let cursor = $state<string>();
	let loading = $state(false);
	let failed = $state('');
	let picking = $state('');
	let canDraw = $state(false);
	let drawing = $state(false);
	let frame = $state<HTMLIFrameElement>();
	let padReady = $state(false);
	let padSlow = $state(false);
	let turn = 0;

	onMount(() => {
		open(did ? 'yours' : 'everyone');
		void hasDoodlePad().then(there => { canDraw = there; });
	});

	function open(next: Shelf) {
		shelf = next;
		doodles = [];
		cursor = undefined;
		void more();
	}

	async function more() {
		const mine = ++turn;
		loading = true;
		failed = '';
		try {
			const page = await (shelf === 'everyone' ? exploreDoodles(cursor) : accountDoodles(shelf === 'yours' ? did! : PLYR_DID, cursor));
			if (mine !== turn) return;
			doodles = [...doodles, ...page.doodles.filter(doodle => !doodles.some(known => known.drawing.uri === doodle.drawing.uri))];
			cursor = page.cursor;
		} catch (error) { if (mine === turn) failed = sayFailure(error, "couldn't load drawings."); }
		finally { if (mine === turn) loading = false; }
	}

	async function pick(doodle: Doodle) {
		picking = doodle.drawing.uri;
		failed = '';
		try {
			const settled = await settleDoodle(doodle);
			if (settled) onpick(settled);
			else failed = 'that drawing was just deleted. pick another.';
		} catch (error) { failed = sayFailure(error, "couldn't get that drawing. try again."); }
		finally { picking = ''; }
	}

	function maker(doodle: Doodle) {
		if (shelf !== 'everyone') return '';
		lookUp(doodle.did);
		return faces[doodle.did]?.name ? ` by ${faces[doodle.did].name}` : '';
	}
	const inUse = (doodle: Doodle) => !!current && 'drawing' in current && current.drawing.uri === doodle.drawing.uri;

	function draw() {
		drawing = true;
		padReady = padSlow = false;
		setTimeout(() => { padSlow = !padReady; }, 8000);
	}

	// the pad signs nobody in and saves nothing: it hands the drawing over (doodl's docs/pad.md)
	function received(event: MessageEvent) {
		if (event.origin !== DOODL || !frame || event.source !== frame.contentWindow || typeof event.data !== 'string') return;
		let message: { type?: unknown; png?: unknown; source?: unknown } | null;
		try { message = JSON.parse(event.data); } catch { return; }
		if (message?.type === 'doodl.pad.ready') padReady = true;
		if (message?.type === 'doodl.pad.drawing' && typeof message.png === 'string' && typeof message.source === 'string') { drawing = false; onpick({ png: message.png, source: message.source }); }
	}

	function hex(variable: string) {
		const context = document.createElement('canvas').getContext('2d')!;
		const probe = document.body.appendChild(document.createElement('i'));
		probe.style.color = `var(${variable})`;
		context.fillStyle = getComputedStyle(probe).color;
		context.fillRect(0, 0, 1, 1);
		probe.remove();
		return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)].map(value => value.toString(16).padStart(2, '0')).join('');
	}
	function pad() {
		const theme = document.documentElement.dataset.theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
		return `${DOODL_PAD}?${new URLSearchParams({ theme, accent: hex('--accent'), 'on-accent': hex('--on-accent') })}`;
	}
</script>

<svelte:window onmessage={received} />
{#if drawing}
	<button type="button" class="text-button back" onclick={() => (drawing = false)}><Icon name="back" size={16} />drawings</button>
	{#if padSlow && !padReady}<p class="note" role="status">the drawing pad isn't answering. go back and try again, or pick a drawing.</p>{/if}
	<iframe title="drawing pad" bind:this={frame} src={pad()}></iframe>
{:else}
	<div class="shelves" role="group" aria-label="whose drawings">
		{#each shelves as name (name)}<button type="button" aria-pressed={shelf === name} onclick={() => open(name)}>{name}</button>{/each}
	</div>
	<div class="scroll">
		<div class="drawings">
			{#if canDraw}<button type="button" class="draw" onclick={draw}><Icon name="edit" size={22} own />draw one</button>{/if}
			<button type="button" class="draw" aria-pressed={!current} onclick={onreset}><Icon name={slot} size={22} own />plyr.fm's</button>
			{#each doodles as doodle (doodle.drawing.uri)}
				<button type="button" class="paper" disabled={!!picking} aria-pressed={inUse(doodle)} aria-label={`use ${doodle.name || 'this drawing'}${maker(doodle)}`} onclick={() => pick(doodle)}>
					<img src={doodleImage(doodle.did, doodle.image, 160)} alt="" loading="lazy" decoding="async" />
				</button>
			{/each}
		</div>
		{#if loading && !doodles.length}<Loading label="loading drawings" inline />
		{:else if !loading && !doodles.length && !failed}<p class="note">{shelf === 'yours' ? "you haven't drawn anything in doodl yet." : 'nothing here yet.'}</p>{/if}
		{#if !loading || doodles.length}<LoadMore {cursor} {loading} error={failed} label="drawings" load={more} />{/if}
	</div>
{/if}

<style>
	.shelves { display: flex; gap: 0.2rem; padding: 0.1rem 0.75rem 0.6rem; }
	.shelves button { min-height: 2.75rem; padding: 0 0.85rem; border: 0; border-radius: 999px; background: none; color: var(--muted); font-size: var(--t-14-4); }
	.shelves button[aria-pressed='true'] { background: var(--raised); color: var(--accent); font-weight: 600; }
	.scroll { flex: 1; min-height: 0; padding: 0.2rem 0.9rem 0.9rem; overflow-y: auto; overscroll-behavior: contain; }
	.drawings { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 0.5rem; }
	.drawings > button { display: grid; place-items: center; aspect-ratio: 1; min-width: 0; padding: 0.5rem; border: 1px solid #e1e1e1; border-radius: 0.85rem; background: #f6f5f2; transition: transform 0.12s; }
	.drawings > button:active { transform: scale(0.94); }
	.drawings > button[aria-pressed='true'] { border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent); }
	.drawings img { width: 100%; height: 100%; min-height: 0; object-fit: contain; }
	.drawings > .draw { align-content: center; gap: 0.3rem; border: 1px dashed var(--line); background: none; color: var(--text); font-size: var(--t-12-8); }
	.back { display: inline-flex; align-items: center; align-self: start; gap: 0.35rem; min-height: 2.75rem; margin-inline-start: 0.75rem; }
	iframe { display: block; flex: 1; width: calc(100% - 1.8rem); min-height: 0; margin: 0 0.9rem 0.9rem; border: 0; color-scheme: normal; }
	.note { padding: 0.75rem 0; color: var(--faint); }
	.back + .note { padding-inline: 1.25rem; }
	@media (prefers-reduced-motion: reduce) { .drawings > button { transition: none; } }
</style>
