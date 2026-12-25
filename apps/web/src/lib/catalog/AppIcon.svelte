<script lang="ts">
	import type { MentionPart } from '@plyr/next-core/track-mentions';

	/** The app's icon over its first letter, so there is something to see before the icon, or without one. */
	let { app }: { app: Pick<MentionPart, 'domain' | 'icon'> } = $props();
	let missing = $state(false);
</script>

<span class="app-icon" aria-hidden="true">{app.domain[0]}{#if !missing}<img src={app.icon} alt="" width="36" height="36" onerror={() => { missing = true; }} />{/if}</span>

<style>
	.app-icon { position: relative; flex: none; display: grid; place-items: center; width: 2.25rem; height: 2.25rem; border-radius: 0.6rem; overflow: hidden; background: var(--raised); color: var(--muted); font-weight: 700; }
	img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
</style>
