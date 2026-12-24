<script lang="ts">
	import type { Painted } from '@plyr/next-core/icon-pack-wearing';

	/** a drawing inside the box one of plyr.fm's icons would take, so it never reaches past its button or into the words next to it */
	let { icon, size = 22, name }: { icon: Painted; size?: number; name?: string } = $props();
</script>

<span class="doodle" class:shape={icon.shape} data-icon={name} aria-hidden="true" style:width="{size / 16}rem" style:height="{size / 16}rem"
	style:--drawing="url({icon.src})" style:--off={icon.off ? `url(${icon.off})` : undefined}></span>

<style>
	.doodle { position: relative; display: inline-block; flex: none; vertical-align: middle; pointer-events: none; }
	.doodle::before { content: ''; position: absolute; inset: 3%; background: var(--drawing) center / contain no-repeat; }
	/* a triangle in the middle of its box looks left of the middle; plyr.fm's own leans the same way */
	[data-icon='play']::before { translate: 7%; }
	:global([aria-pressed='false']) > .doodle:not(.shape)::before { background-image: var(--off, var(--drawing)); }
	.shape::before { background: currentColor; -webkit-mask: var(--drawing) center / contain no-repeat; mask: var(--drawing) center / contain no-repeat; }
	/* on an accent button with words, a drawing in the accent's shades would vanish, so it's one color */
	:global(.primary) > .doodle::before { background: currentColor; -webkit-mask: var(--drawing) center / contain no-repeat; mask: var(--drawing) center / contain no-repeat; }
	@media (forced-colors: active) { .shape::before { background: ButtonText; } }
</style>
