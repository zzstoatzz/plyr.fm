<script lang="ts">
	import { fade, fly } from '$lib/motion';
	import { toast, type Toast } from '$lib/toast.svelte';
	import Artwork from './Artwork.svelte';
	import Icon from './Icon.svelte';
	import JobPill from './JobPill.svelte';

	const icons = { success: 'done', info: 'info', warning: 'info', error: 'failed' } as const;

	let region = $state<HTMLElement>();
	// Now playing and the sheets are modal: nothing outside them can be seen or pressed. So the messages live in the top
	// one while it is open, and go back to the page when it closes or is taken away.
	function place(raise = false) {
		if (!region) return;
		const top = [...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body;
		if (region.parentElement === top && region.matches(':popover-open') && !raise) return;
		if (region.matches(':popover-open')) region.hidePopover();
		top.append(region);
		region.showPopover();
	}
	$effect(() => { if (toast.items.length) place(); });
	$effect(() => {
		const home = region;
		const changed = (event: Event) => { if (event.target instanceof HTMLDialogElement) place(true); };
		document.addEventListener('toggle', changed, true);
		document.addEventListener('close', changed, true);
		// a page that leaves takes its open sheet along without closing it
		const gone = new MutationObserver(() => { if (home && !home.isConnected && toast.items.length) place(); });
		gone.observe(document.body, { childList: true, subtree: true });
		return () => {
			document.removeEventListener('toggle', changed, true);
			document.removeEventListener('close', changed, true);
			gone.disconnect();
			home?.remove();
		};
	});
	const phone = () => matchMedia('(max-width: 720px)').matches;

	function run(item: Toast) {
		toast.dismiss(item.id);
		item.action?.run();
	}
</script>

<!-- the messages move around the page, so this one element stays put to hold their place -->
<div class="jobs">
	<JobPill />
	<div bind:this={region} popover="manual" class="toasts" data-player-no-pull role="region" aria-live="polite" aria-label="notifications">
		{#each toast.items.filter(item => !item.leaving) as item (item.id)}
			<div class="toast" data-testid="toast" role={item.type === 'error' ? 'alert' : undefined} in:fly={{ y: phone() ? -8 : 8, spring: 'snap' }} out:fade={{ fade: 'slow' }}>
				{#if item.action}
					<button type="button" onclick={() => run(item)}>
						{#if item.action.face !== undefined}<span class="face"><Artwork src={item.action.face || undefined} fallbackIcon="user" eager /></span>
						{:else}<span class="icon {item.type}"><Icon name={icons[item.type]} size={16} /></span>{/if}
						<span class="message" class:brief={item.type === 'success' || item.action.face !== undefined}>{item.message}</span>
						<span class="action">{item.action.label}{item.action.stays ? '' : ' ›'}</span>
					</button>
				{:else}
					<span class="row">
						<span class="icon {item.type}"><Icon name={icons[item.type]} size={16} /></span>
						<span class="message" class:brief={item.type === 'success'}>{item.message}</span>
					</span>
				{/if}
			</div>
		{/each}
	</div>
</div>

<style>
	/* phones: top middle, since the player, the tabs and the play controls fill the bottom */
	.toasts { position: fixed; inset: calc(env(safe-area-inset-top) + 0.75rem) auto auto 50%; translate: -50% 0; margin: 0; padding: 0; border: 0; width: max-content; max-width: min(calc(100vw - 1.5rem), 26rem); background: none; color: inherit; overflow: visible; flex-direction: column; align-items: center; gap: 0.5rem; pointer-events: none; }
	.toasts:popover-open { display: flex; }
	/* someone joining your jam drops in at the same spot, so messages wait underneath */
	:global(body:has(.arrival)) .toasts { top: calc(env(safe-area-inset-top) + 5.25rem); }
	/* the opposite of the page, so it stands out on any cover or wash */
	.toast { color-scheme: dark; max-width: 100%; border-radius: 0.7rem; background: var(--surface); box-shadow: 0 0.5rem 1.75rem rgb(0 0 0 / 0.35); color: var(--text); font-size: var(--t-14); }
	:global(:root[data-theme='dark']) .toast { color-scheme: light; }
	@media (prefers-color-scheme: dark) { :global(:root:not([data-theme='light'])) .toast { color-scheme: light; } }
	.toast button, .row { display: flex; align-items: center; gap: 0.6rem; min-height: 2.75rem; padding: 0.55rem 0.9rem; width: 100%; border: 0; background: none; color: inherit; font: inherit; text-align: start; border-radius: inherit; }
	/* only a message with something to press takes a touch: the rest let a pull or a tap through to what they cover */
	.toast button { pointer-events: auto; cursor: pointer; }
	.toast button:hover { background: var(--hover); }
	.message { min-width: 0; overflow-wrap: anywhere; }
	/* a long title in good news can't grow the message down over the cover; what went wrong is always said in full */
	.brief { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }
	.icon { display: grid; flex: none; color: var(--muted); }
	.face { width: 1.75rem; flex: none; border-radius: 50%; overflow: hidden; margin-left: -0.2rem; }
	.icon.success { color: var(--accent); }
	.icon.error, .icon.warning { color: var(--danger); }
	.action { flex: none; color: var(--accent); font-weight: 650; white-space: nowrap; }
	.jobs { position: fixed; left: calc(var(--sidebar) + 1rem); right: 1rem; bottom: calc(var(--toast-dock, 0px) + 1rem); display: grid; justify-items: start; pointer-events: none; }
	/* wider: bottom middle, just above the player; at the edge on now playing, which covers it */
	@media (min-width: 721px) {
		.toasts, :global(body:has(.arrival)) .toasts { inset: auto auto calc(var(--toast-dock, 0px) + 1.5rem) 50%; }
		.toasts:popover-open { flex-direction: column-reverse; }
		/* clear of the upload pill, and of a form's own bar */
		:global(body:has(.job-pill, [data-bottom-bar])) .toasts { bottom: calc(var(--toast-dock, 0px) + 6rem); }
		:global(body dialog.now-sheet) .toasts { bottom: 1.5rem; }
	}
	@media (max-width: 720px) {
		.jobs { left: 0.75rem; right: 0.75rem; justify-items: stretch; bottom: calc(var(--tabs) + var(--toast-dock, 0px) + 0.6rem); }
	}
</style>
