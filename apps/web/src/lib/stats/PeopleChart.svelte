<script lang="ts">
	/** Likes and playlist adds over time, stacked, with the cover of a busy bar's most acted-on track perched on it
	 *  and plays as a faint line behind. Hover or arrow through the bars; pressing one picks it for the panel below. */
	import Artwork from '$lib/ui/Artwork.svelte';
	import { barDetail, barTicks } from './ranges';

	type Bar = { start: string; likes: number; adds: number; cover?: string };
	let { bars, hours, plays, label, selected = $bindable<number | undefined>() }: {
		bars: Bar[]; hours: number; plays?: number[]; label: string; selected?: number;
	} = $props();

	let width = $state(0);
	let hovered = $state<number>();
	let tipWidth = $state(0);
	const narrow = $derived(width < 640);
	const height = $derived(narrow ? 210 : 300);
	const room = $derived(narrow ? 36 : 54);
	const bottom = 22;
	const plot = $derived(height - bottom - room);
	const step = $derived(bars.length ? width / bars.length : 0);
	const gap = $derived(step > 8 ? Math.min(5, step * 0.18) : step > 3 ? step * 0.2 : 0);
	const max = $derived(Math.max(1, ...bars.map(bar => bar.likes + bar.adds)));
	const scale = $derived(plot / max);
	const base = $derived(height - bottom);
	const coverSize = $derived(narrow ? 26 : Math.min(40, Math.max(26, step * 1.1)));
	const ticks = $derived(barTicks(bars.map(bar => bar.start), hours));
	const ticksShown = $derived.by(() => {
		let last = -Infinity;
		return bars.flatMap((_, index) => {
			const x = index * step;
			if (!ticks[index] || x - last < 48) return [];
			last = x;
			return [{ x, text: ticks[index]! }];
		});
	});
	/** busiest bars first; each cover keeps its own room, so a crowded stretch shows only the busiest */
	const perched = $derived.by(() => {
		const floor = max * 0.12;
		const taken: number[] = [];
		const order = bars.map((bar, index) => ({ bar, index })).filter(({ bar }) => bar.cover && bar.likes + bar.adds >= Math.max(1, floor))
			.sort((a, b) => b.bar.likes + b.bar.adds - (a.bar.likes + a.bar.adds));
		for (const { index } of order) {
			const x = index * step + step / 2;
			if (taken.every(other => Math.abs(other * step + step / 2 - x) >= coverSize + 4)) taken.push(index);
			if (taken.length >= (narrow ? 5 : 9)) break;
		}
		return new Set(taken);
	});
	const playsLine = $derived.by(() => {
		if (!plays?.length || plays.length !== bars.length) return '';
		const top = Math.max(1, ...plays);
		return plays.map((value, index) => `${(index * step + step / 2).toFixed(1)},${(base - (plot * 0.7 * value) / top).toFixed(1)}`).join(' ');
	});
	const tipAt = $derived(hovered);

	function key(event: KeyboardEvent) {
		if (!bars.length) return;
		const at = selected ?? bars.length - 1;
		const next = event.key === 'ArrowLeft' ? at - 1 : event.key === 'ArrowRight' ? at + 1 : event.key === 'Home' ? 0 : event.key === 'End' ? bars.length - 1 : undefined;
		if (next === undefined) return;
		event.preventDefault();
		selected = Math.min(bars.length - 1, Math.max(0, next));
	}
	function at(event: PointerEvent) {
		const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
		const index = Math.floor((event.clientX - box.left) / (step || 1));
		return index >= 0 && index < bars.length ? index : undefined;
	}
	const both = (bar: Bar) => [bar.likes ? `${bar.likes.toLocaleString()} ${bar.likes === 1 ? 'like' : 'likes'}` : '', bar.adds ? `${bar.adds.toLocaleString()} added` : ''].filter(Boolean).join(' · ') || 'nothing';
</script>

<div class="chart" bind:clientWidth={width} style:height="{height}px">
	{#if width}
		<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions, a11y_click_events_have_key_events -->
		<div class="surface" role="group" aria-label={label} aria-roledescription="bar chart" tabindex="0" onkeydown={key}
			onpointermove={event => { if (event.pointerType === 'mouse') hovered = at(event); }} onpointerleave={() => { hovered = undefined; }}
			onclick={event => { const index = at(event as unknown as PointerEvent); if (index !== undefined) selected = index; }}>
			<svg {width} {height} aria-hidden="true">
				<line x1="0" x2={width} y1={base + 0.5} y2={base + 0.5} class="floor" />
				{#if playsLine}<polyline points={playsLine} class="plays" />{/if}
				{#each bars as bar, index (bar.start)}
					{#if bar.likes + bar.adds}
						{@const likeHeight = bar.likes * scale}
						{@const addHeight = bar.adds * scale}
						{@const lift = Math.max(0, 2 - likeHeight - addHeight)}
						<g class:on={index === selected} class:dim={hovered !== undefined && hovered !== index && selected !== index}>
							{#if bar.likes}<rect class="like" x={index * step + gap / 2} y={base - likeHeight - lift} width={Math.max(1, step - gap)} height={likeHeight + lift} />{/if}
							{#if bar.adds}<rect class="add" x={index * step + gap / 2} y={base - likeHeight - addHeight - lift} width={Math.max(1, step - gap)} height={addHeight} />{/if}
						</g>
					{/if}
				{/each}
				{#if selected !== undefined && bars[selected]}
					{@const bar = bars[selected]}
					<rect class="picked" x={selected * step + gap / 2 - 2.5} y={base - Math.max(2, (bar.likes + bar.adds) * scale) - 2.5} width={Math.max(1, step - gap) + 5} height={Math.max(2, (bar.likes + bar.adds) * scale) + 2.5} />
				{/if}
				{#each ticksShown as tick (tick.x)}<text x={tick.x} y={height - 5} class="axis">{tick.text}</text>{/each}
			</svg>
			{#each bars as bar, index (bar.start)}
				{#if perched.has(index)}
					<span class="perch" style:width="{coverSize}px" style:left="{index * step + step / 2 - coverSize / 2}px"
						style:top="{base - (bar.likes + bar.adds) * scale - coverSize - 8}px"><Artwork src={bar.cover} /></span>
				{/if}
			{/each}
		</div>
		{#if tipAt !== undefined && bars[tipAt]}
			{@const bar = bars[tipAt]}
			<div class="tip" bind:offsetWidth={tipWidth} style:left="{Math.max(0, Math.min(width - tipWidth, tipAt * step + step / 2 - tipWidth / 2))}px"
				style:top="{base - (bar.likes + bar.adds) * scale - (perched.has(tipAt) ? coverSize + 14 : 8)}px">
				<b>{both(bar)}</b><span>{barDetail(bar.start, hours)}</span>
			</div>
		{/if}
		<p class="sr" aria-live="polite">{selected !== undefined && bars[selected] ? `${barDetail(bars[selected].start, hours)}: ${both(bars[selected])}` : ''}</p>
	{/if}
</div>

<style>
	.chart { position: relative; min-width: 0; }
	.surface { position: absolute; inset: 0; cursor: pointer; touch-action: pan-y; border-radius: 4px; }
	.surface:focus-visible { outline: 2px solid var(--accent); outline-offset: 6px; }
	svg { display: block; overflow: visible; }
	.floor { stroke: var(--line); }
	.like { fill: var(--accent); }
	.add { fill: var(--add); }
	g { transition: opacity var(--fade-quick); }
	g.dim { opacity: 0.55; }
	.picked { fill: none; stroke: var(--text); stroke-width: 2; rx: 3; }
	.plays { fill: none; stroke: var(--text); stroke-opacity: 0.22; stroke-width: 1.5; stroke-linejoin: round; pointer-events: none; }
	.axis { fill: var(--faint); font-size: var(--t-12); font-family: inherit; }
	.perch { position: absolute; border-radius: 5px; overflow: hidden; box-shadow: 0 0 0 2px var(--bg), 0 2px 8px rgb(0 0 0 / 0.25); pointer-events: none; }
	.tip { position: absolute; display: grid; gap: 0.1rem; padding: 0.4rem 0.65rem; border-radius: 0.25rem; background: var(--text); color: var(--bg);
		font-size: var(--t-13-6); line-height: 1.3; white-space: nowrap; pointer-events: none; box-shadow: 0 6px 20px rgb(0 0 0 / 0.25); transform: translateY(-100%); }
	.tip b { font-size: var(--t-15); }
	.tip span { opacity: 0.75; }
	.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
</style>
