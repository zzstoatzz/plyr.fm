<script lang="ts">
	/** Which apps plays come from, as a small pie with every slice named beside it. Shares only. */
	export type Share = { app: 'web-computer' | 'web-phone' | 'iphone' | 'other'; percent: number };

	let { shares }: { shares: Share[] } = $props();
	const names = { 'web-computer': 'computer browser', 'web-phone': 'phone browser', iphone: 'iPhone app', other: 'other apps' };
	/** a point on the pie's edge, clockwise from the top */
	const edge = (percent: number) => `${20 * Math.sin(percent * Math.PI / 50)} ${-20 * Math.cos(percent * Math.PI / 50)}`;
	const slices = $derived(shares.map(({ app, percent }, index) => {
		const from = shares.slice(0, index).reduce((sum, share) => sum + share.percent, 0);
		// an arc that ends where it starts draws nothing, so a slice stops just short of the whole pie
		return { app, percent, path: `M0 0L${edge(from)}A20 20 0 ${percent > 50 ? 1 : 0} 1 ${edge(from + Math.min(percent, 99.99))}Z` };
	}));
</script>

<div class="share">
	<svg viewBox="-21 -21 42 42" aria-hidden="true">
		{#each slices as slice (slice.app)}
			<path class={slice.app} d={slice.path} />
		{/each}
	</svg>
	<ul>
		{#each slices as slice (slice.app)}
			<li><i class={slice.app}></i><span>{names[slice.app]}</span><b>{slice.percent < 1 ? 'under 1' : Math.round(slice.percent)}%</b></li>
		{/each}
	</ul>
</div>

<style>
	.share { display: flex; align-items: center; gap: 2.75rem; padding-top: 1.4rem; }
	svg { width: 10.5rem; flex: none; }
	path { fill: var(--slice); stroke: var(--bg); stroke-width: 0.5; stroke-linejoin: round; }
	.web-computer { --slice: var(--accent); }
	.web-phone { --slice: color-mix(in srgb, var(--accent) 50%, var(--bg)); }
	.iphone { --slice: var(--add); }
	.other { --slice: color-mix(in srgb, var(--text) 35%, var(--bg)); }
	ul { list-style: none; margin: 0; padding: 0; flex: 0 1 26rem; min-width: 0; }
	li { display: flex; align-items: center; gap: 0.7rem; padding-block: 0.55rem; border-bottom: 1px solid var(--line); font-size: var(--t-15); }
	li i { width: 0.75rem; height: 0.75rem; border-radius: 3px; background: var(--slice); flex: none; }
	li b { margin-left: auto; font-variant-numeric: tabular-nums; white-space: nowrap; }
	@media (max-width: 720px) {
		.share { gap: 1.25rem; }
		svg { width: 7rem; }
		ul { flex: 1; }
		li { font-size: var(--t-13-6); }
	}
</style>
