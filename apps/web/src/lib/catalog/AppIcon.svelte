<script lang="ts">
	import type { MentionRow } from '@plyr/next-core/track-mentions';

	/** An app's icon in the corner of a face, over the app's first letter, so there is something to see before the icon, or without one. */
	let { app }: { app: Pick<MentionRow, 'domain' | 'icon'> } = $props();
	let missing = $state(false);
</script>

<span class="app-icon" aria-hidden="true">{app.domain[0]}{#if !missing}<img src={app.icon} alt="" width="18" height="18" onerror={() => { missing = true; }} />{/if}</span>

<style>
	.app-icon { position: absolute; inset-inline-end: -0.3rem; bottom: -0.2rem; display: grid; place-items: center; width: 1.15rem; height: 1.15rem; border-radius: 0.35rem; overflow: hidden; background: var(--raised); box-shadow: 0 0 0 2px var(--surface); color: var(--muted); font-size: var(--t-10-5); font-weight: 700; line-height: 1; }
	img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
</style>
