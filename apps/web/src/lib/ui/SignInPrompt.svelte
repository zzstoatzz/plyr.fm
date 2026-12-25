<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';

	// a page that needs an account, seen without one: `to` finishes "sign in to …", and signing in comes back here.
	// `replace` where the page is an editor laid over another, so Back leaves it instead of returning to it
	let { to, replace = false }: { to: string; replace?: boolean } = $props();
	const href = $derived(`${resolve('/(app)/login')}?${new URLSearchParams({ return_to: page.url.pathname + page.url.search })}`);
</script>

<div class="prompt">
	<p class="state">sign in to {to}.</p>
	<a class="hero-pill primary" {href} data-sveltekit-replacestate={replace ? '' : 'off'}>sign in</a>
</div>

<style>
	.prompt { display: grid; justify-items: start; gap: 0.75rem; }
</style>
