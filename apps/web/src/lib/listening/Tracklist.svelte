<script lang="ts">
	import { untrack } from 'svelte';
	import { clock, type Chapter } from '@plyr/next-core/chapters';
	import { reducedMotion } from '$lib/motion';
	import Icon from '$lib/ui/Icon.svelte';
	import PlayingWave from '$lib/ui/PlayingWave.svelte';

	// A long tracklist rests on the chapters around the playing one and follows it along; "show all" unrolls the rest.
	// Beside the cover it shows as many as fit under the controls, so it neither moves them nor makes the page scroll;
	// opened there, it takes a little more room if it must and scrolls inside itself past that.
	let { chapters, current, playing, seek }: { chapters: Chapter[]; current: number; playing: boolean; seek: (seconds: number) => void } = $props();

	const NEARBY = 3;
	/** The rows an open list asks for beside the cover, and the fewest it settles for when the window is short. */
	const OPEN = { asks: 6, least: 4 };
	// how many rows there is room for; hiding a single row behind a button saves nothing, so one more than NEARBY still counts
	let room = $state(NEARBY + 1);
	const long = $derived(chapters.length > room);
	const shown = $derived(long ? Math.min(NEARBY, room) : chapters.length);
	const first = $derived(long ? Math.max(0, Math.min(current - Math.floor(shown / 2), chapters.length - shown)) : 0);
	const id = $props.id();
	let open = $state(false);
	let section: HTMLElement;
	let heading: HTMLElement;
	let view: HTMLDivElement;
	let list: HTMLOListElement;
	// where each row starts, and where the last one ends
	let edges = $state.raw<number[]>([]);
	let above = $state(false);
	let below = $state(false);
	let folding: { height: number; top: number } | undefined;

	const end = $derived(edges.at(-1) ?? 0);
	const nearby = $derived(edges.length ? edges[first + shown] - edges[first] : 0);
	const height = $derived(open ? end : nearby);
	let opened = $state(0);
	// a page already taller than the window has nothing to protect, so it gets every row it would show elsewhere
	let scrolls = $state(false);
	const floor = $derived(open ? opened : scrolls ? nearby : edges[1] ?? 0);

	function measure() {
		const rows = [...list.children] as HTMLElement[];
		const next = [...rows.map(row => row.offsetTop), list.offsetHeight];
		if (next.some((edge, index) => edge !== edges[index])) edges = next;
	}
	/** Beside the cover the section's height is the space under the controls, whatever the list shows. */
	const beside = () => getComputedStyle(section).contain === 'size';
	/** The space above the controls, which an open list may take before the page has to scroll. */
	const spare = () => parseFloat(getComputedStyle(section.parentElement!).gridTemplateRows) || 0;
	function fit() {
		if (open || folding || !edges.length) return;
		scrolls = beside() && spare() < 1;
		if (!beside() || scrolls) { room = NEARBY + 1; return; }
		const space = section.clientHeight - heading.offsetHeight + 1;
		if (chapters.length <= NEARBY + 1 && end <= space) { room = NEARBY + 1; return; }
		const start = Math.max(0, Math.min(current - 1, chapters.length - NEARBY));
		let rows = 1;
		while (rows < NEARBY && edges[start + rows + 1] - edges[start] <= space) rows++;
		room = rows;
	}
	function look() {
		above = open && view.scrollTop > 1;
		below = open && view.scrollTop + view.clientHeight < view.scrollHeight - 1;
	}
	// while it folds, the rows glide to the playing one in step with the height
	function resized() {
		if (folding) {
			const left = Math.max(0, Math.min(1, (view.clientHeight - nearby) / (folding.height - nearby)));
			view.scrollTop = edges[first] + (folding.top - edges[first]) * left;
			if (!left) folding = undefined;
		}
		look();
	}
	function toggle() {
		if (!open) {
			const most = section.clientHeight + (beside() ? spare() : 0) - heading.offsetHeight;
			opened = Math.min(end, edges[OPEN.asks] ?? end, Math.max(edges[OPEN.least] ?? end, most));
		}
		folding = open && view.clientHeight - nearby > 1 ? { height: view.clientHeight, top: view.scrollTop } : undefined;
		open = !open;
	}

	$effect(() => {
		untrack(measure);
		// what these read can change the very size they watch, so it lands on the next frame
		let next = 0;
		const later = () => { cancelAnimationFrame(next); next = requestAnimationFrame(() => { measure(); fit(); }); };
		const sizes = new ResizeObserver(later);
		for (const node of [list, view, section]) sizes.observe(node);
		const glide = new ResizeObserver(resized);
		glide.observe(view);
		return () => { cancelAnimationFrame(next); sizes.disconnect(); glide.disconnect(); };
	});
	let settled = false;
	$effect(() => {
		const top = edges[first];
		if (open || top === undefined || folding) return;
		// a view still shrinking can't scroll that far yet
		if (view.clientHeight - nearby > 1 && view.scrollHeight - view.clientHeight < top) { folding = { height: view.clientHeight, top: view.scrollTop }; return; }
		view.scrollTo({ top, behavior: settled && !reducedMotion() ? 'smooth' : 'instant' });
		settled = true;
	});
</script>

<section bind:this={section} class="chapters" aria-label="Tracklist" data-testid="now-playing-chapters" style:--height={edges.length ? `${height}px` : undefined} style:--floor={`${floor}px`}>
	<header bind:this={heading}>
		<h2>tracklist</h2>
		{#if long}<button type="button" class="text-button" aria-expanded={open} aria-controls={id} onclick={toggle}>{open ? 'show less' : `show all ${chapters.length}`}<span class="turn" class:open><Icon name="down" size={16} /></span></button>{/if}
	</header>
	<div bind:this={view} {id} class="view" class:above class:below onscroll={look}>
		<ol bind:this={list} class="tracklist">
			{#each chapters as item, index (item.start)}
				<li inert={!open && (index < first || index >= first + shown)}><button type="button" class="text-button" aria-current={current === index ? 'true' : undefined} onclick={() => seek(item.start)}>
					<span>{clock(item.start)}</span><span>{item.label}</span>{#if current === index && playing}<PlayingWave />{/if}
				</button></li>
			{/each}
		</ol>
	</div>
</section>

<style>
	.chapters { --heading: 2.75rem; display: flex; flex-direction: column; }
	header { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; min-height: var(--heading); }
	h2 { margin: 0; font-size: var(--t-16); }
	header button { gap: 0.25rem; margin-inline-end: -0.6rem; min-height: var(--heading); color: var(--muted); font-size: var(--t-14); }
	.turn { display: flex; transition: transform var(--spring-snap-ms) var(--spring-snap); }
	.turn.open { transform: rotate(180deg); }
	.view { --fade-top: 0rem; --fade-bottom: 0rem; flex: 0 1 auto; min-height: 0; height: var(--height, auto); margin-inline: -0.5rem; overflow: hidden; transition: height var(--spring-snap-ms) var(--spring-snap); }
	.view:is(.above, .below) { overflow-y: auto; overscroll-behavior: contain; scrollbar-width: none; mask-image: linear-gradient(transparent, #000 var(--fade-top), #000 calc(100% - var(--fade-bottom)), transparent); }
	.view::-webkit-scrollbar { display: none; }
	.above { --fade-top: 1.5rem; }
	.below { --fade-bottom: 1.5rem; }
	.tracklist { position: relative; margin: 0; }
	.tracklist button:focus-visible { outline-offset: -2px; }
	[aria-current] { color: var(--accent); }
	@media (min-width: 800px) and (hover: hover) { .tracklist button { min-height: 2.25rem; padding-block: 0.25rem; } .chapters { --heading: 2.25rem; } }
	/* beside the cover: takes the room under the controls and asks the page for no more than its floor */
	@media (min-width: 800px) {
		:global(.sheet) > .chapters { contain: size; min-height: calc(var(--heading) + var(--floor)); transition: min-height var(--spring-snap-ms) var(--spring-snap); }
	}
</style>
