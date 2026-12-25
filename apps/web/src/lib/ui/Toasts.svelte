<script lang="ts">
	import { fade, fly } from '$lib/motion';
	import { toast, type Toast } from '$lib/toast.svelte';
	import Icon from './Icon.svelte';
	import JobPill from './JobPill.svelte';

	const icons = { success: 'done', info: 'info', warning: 'info', error: 'failed' } as const;

	let region = $state<HTMLElement>();
	// now playing and the sheets are modal, drawn over the page, so a message sent from one is lifted above it
	$effect(() => {
		if (!region) return;
		region.popover = null;
		if (!toast.items.length || !document.querySelector('dialog[open]')) return;
		region.popover = 'manual';
		region.showPopover();
	});

	function run(item: Toast) {
		toast.dismiss(item.id);
		item.action?.run();
	}
</script>

<div bind:this={region} class="toasts" role="region" aria-live="polite" aria-label="notifications">
	{#each toast.items.filter(item => !item.leaving) as item (item.id)}
		<div class="toast" data-testid="toast" role={item.type === 'error' ? 'alert' : undefined} in:fly={{ y: 8, spring: 'snap' }} out:fade={{ fade: 'slow' }}>
			{#if item.action}
				<button type="button" onclick={() => run(item)}>
					<span class="icon {item.type}"><Icon name={icons[item.type]} size={16} /></span>
					<span class="message">{item.message}</span>
					<span class="action">{item.action.label} ›</span>
				</button>
			{:else}
				<span class="row">
					<span class="icon {item.type}"><Icon name={icons[item.type]} size={16} /></span>
					<span class="message">{item.message}</span>
				</span>
			{/if}
		</div>
	{/each}
	<JobPill />
</div>

<style>
	.toasts { position: fixed; margin: 0; padding: 0; border: 0; width: auto; background: none; color: inherit; overflow: visible; top: auto; left: calc(var(--sidebar) + 1rem); right: 1rem; bottom: calc(var(--toast-dock, 0px) + 1rem); display: grid; justify-items: start; gap: 0.5rem; pointer-events: none; max-width: calc(100vw - var(--sidebar) - 2rem); }
	.toast { pointer-events: auto; max-width: 100%; border: 1px solid var(--line); border-radius: 0.7rem; background: color-mix(in srgb, var(--surface) 92%, transparent); backdrop-filter: blur(12px); box-shadow: 0 0.5rem 1.5rem rgb(0 0 0 / 0.18); color: var(--text); font-size: var(--t-14); }
	.toast button, .row { display: flex; align-items: center; gap: 0.6rem; min-height: 2.75rem; padding: 0.55rem 0.9rem; width: 100%; border: 0; background: none; color: inherit; font: inherit; text-align: start; border-radius: inherit; }
	.toast button { cursor: pointer; }
	.toast button:hover { background: var(--hover); }
	.message { min-width: 0; overflow-wrap: anywhere; }
	.icon { display: grid; flex: none; color: var(--muted); }
	.icon.success { color: var(--accent); }
	.icon.error, .icon.warning { color: var(--danger); }
	.action { flex: none; color: var(--accent); font-weight: 650; white-space: nowrap; }
	@media (max-width: 720px) {
		.toasts { left: 0.75rem; right: 0.75rem; max-width: none; justify-items: stretch; bottom: calc(var(--tabs) + var(--toast-dock, 0px) + 0.6rem); }
	}
</style>
