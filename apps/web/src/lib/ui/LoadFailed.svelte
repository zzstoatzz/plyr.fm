<script lang="ts">
	/** The one line for a part of a page that didn't load, in the place it would have been, with a way to ask again.
	 *  Something the listener pressed that failed is a toast instead, or a line inside the form it was sent from. */
	let { what, message = `could not load ${what}.`, retry, busy = false }: { what?: string; /** in place of "could not load …" */ message?: string; retry: () => void; busy?: boolean } = $props();
</script>

<p class="state" role="alert">{message} <button class="text-button" type="button" disabled={busy} onclick={retry}>try again</button></p>

<style>
	button { color: var(--accent); font-weight: 600; }
</style>
