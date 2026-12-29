<script lang="ts">
	import Artwork from './ui/Artwork.svelte';
	import Icon from './ui/Icon.svelte';

	interface Actor { did: string; handle: string; displayName?: string; avatar?: string }
	// picking a match fills the field; only the form's own button starts sign-in. with `onpick`, picking is the whole answer
	let { value = $bindable(''), disabled, prefix = 'account', placeholder = 'you.bsky.social', onpick }: { value?: string; disabled: boolean; prefix?: string; placeholder?: string; onpick?: (actor: Actor) => void } = $props();
	let input = $state<HTMLInputElement>();
	let actors = $state.raw<Actor[]>([]);
	let active = $state(-1);
	let focused = $state(false);
	let dismissed = $state(false);
	// the handle that was just picked; the list stays shut until the field changes again
	let picked = $state('');
	let touch: number | undefined;
	const open = $derived(focused && !dismissed && value !== picked && actors.length > 0 && !disabled);

	// suggestions stay up while the next answer is on its way, so the list never flashes empty between keystrokes
	$effect(() => {
		const query = value.trim().replace(/^at:\/\//i, '').replace(/^@/, '');
		active = -1;
		if (disabled || query.length < 2 || query.startsWith('did:')) { actors = []; return; }
		const controller = new AbortController();
		const timer = setTimeout(() => {
			const endpoint = new URL('https://typeahead.waow.tech/xrpc/app.bsky.actor.searchActorsTypeahead');
			endpoint.search = new URLSearchParams({ q: query, limit: '8' }).toString();
			void fetch(endpoint, { signal: controller.signal, headers: { 'X-Client': 'plyr.fm' } })
				.then(async response => {
					if (!response.ok || controller.signal.aborted) return;
					const result: { actors?: Actor[] } = await response.json();
					if (!controller.signal.aborted) actors = result.actors ?? [];
				}).catch(() => {});
		}, 120);
		return () => { clearTimeout(timer); controller.abort(); };
	});

	function choose(actor: Actor) {
		if (onpick) { clear(); onpick(actor); return; }
		const { handle } = actor;
		value = handle;
		picked = handle;
		dismissed = true;
		// picking ends the edit, so the phone keyboard goes away and can't restore the typed prefix
		input?.blur();
	}

	function clear() {
		value = '';
		picked = '';
		actors = [];
		dismissed = false;
		input?.focus();
	}

	function keydown(event: KeyboardEvent) {
		if (!open || event.isComposing) return;
		if (event.key === 'Escape') {
			event.preventDefault();
			dismissed = true;
		} else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			active = event.key === 'ArrowDown'
				? (active + 1) % actors.length
				: active <= 0 ? actors.length - 1 : active - 1;
			document.getElementById(prefix + '-match-' + active)?.scrollIntoView({ block: 'nearest' });
		} else if (event.key === 'Enter' && actors[active]) {
			event.preventDefault();
			choose(actors[active]);
		}
	}

	// a finger picks on lift, and only if it lifts on the same row; a scroll through the list picks nothing
	function lifted(event: PointerEvent, actor: Actor) {
		if (touch !== event.pointerId) return;
		touch = undefined;
		const { left, right, top, bottom } = (event.currentTarget as HTMLElement).getBoundingClientRect();
		if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) { focused = document.activeElement === input; return; }
		choose(actor);
		// the list folds away under the finger, so the click that follows the lift would land on whatever moved there
		const swallow = (click: MouseEvent) => { click.preventDefault(); click.stopPropagation(); done(); };
		const done = () => removeEventListener('click', swallow, true);
		addEventListener('click', swallow, true);
		setTimeout(done, 400);
	}
</script>

<div class="picker" class:plain={!!onpick}>
	<div class="box">
		<input bind:this={input} id={prefix + '-handle'} type="search" role="combobox" aria-autocomplete="list" aria-expanded={open}
			aria-controls={prefix + '-matches'} aria-activedescendant={open && active >= 0 ? prefix + '-match-' + active : undefined}
			aria-label={onpick ? placeholder : undefined} bind:value {disabled} autocomplete="off" autocapitalize="none" spellcheck="false"
			data-1p-ignore data-lpignore data-bwignore {placeholder}
			onfocus={() => { focused = true; dismissed = false; }}
			onblur={() => { if (touch === undefined) focused = false; }}
			oninput={() => { dismissed = false; }} onkeydown={keydown} />
		{#if value && !disabled}
			<button type="button" class="clear" aria-label="clear handle" onpointerdown={event => event.preventDefault()} onclick={clear}><Icon name="remove" size={16} /></button>
		{/if}
	</div>
	<div role="listbox" id={prefix + '-matches'} aria-label="matching accounts" hidden={!open}>
		{#each actors as actor, index (actor.did)}
			<button role="option" type="button" tabindex="-1" id={prefix + '-match-' + index} aria-selected={active === index}
				onpointerdown={event => { event.preventDefault(); if (event.pointerType === 'touch' && event.isPrimary) touch = event.pointerId; }}
				onpointercancel={event => { if (touch === event.pointerId) { touch = undefined; focused = document.activeElement === input; } }}
				onpointerup={event => lifted(event, actor)}
				onclick={() => choose(actor)}>
				<span class="avatar"><Artwork src={actor.avatar} fallbackIcon="user" eager /></span>
				<span class="result">
					<strong class="truncate">{actor.displayName || '@' + actor.handle}</strong>
					{#if actor.displayName}<small class="truncate">@{actor.handle}</small>{/if}
				</span>
			</button>
		{/each}
	</div>
</div>

<style>
	.picker { display: grid; gap: 0.35rem; min-width: 0; }
	.box { position: relative; }
	input { width: 100%; background: var(--bg); border: 1px solid var(--line); border-radius: 0.55rem; padding: 0.72rem 2.75rem 0.72rem 0.72rem; min-height: 2.75rem; }
	input::-webkit-search-cancel-button { display: none; }
	.clear { position: absolute; inset: 0 0 0 auto; display: grid; place-items: center; width: 2.75rem; padding: 0; border: 0; background: none; color: var(--muted); }
	/* the list sits in the flow under the field, so a sheet or a short page never clips it */
	[role='listbox'] { max-height: min(35dvh, 18rem); overflow-y: auto; overscroll-behavior: contain; border: 1px solid var(--line); border-radius: 0.6rem; background: var(--surface); }
	[role='listbox'][hidden] { display: none; }
	[role='option'] { display: flex; align-items: center; gap: 0.65rem; width: 100%; min-height: 3rem; padding: 0.45rem 0.65rem; border: 0; background: transparent; color: var(--text); font: inherit; text-align: start; }
	[role='option']:hover, [aria-selected='true'] { background: var(--hover); }
	/* picking is the whole answer: matches are the sheet's own list, not a dropdown on a form */
	.plain { gap: 0.5rem; }
	.plain input { padding-inline-start: 1rem; border-color: transparent; border-radius: 999px; background: var(--hover); }
	.plain input:focus-visible { outline-width: 1px; outline-offset: 0; }
	.plain [role='listbox'] { max-height: none; margin-inline: -0.65rem; border: 0; border-radius: 0; background: none; }
	.plain [role='option'] { min-height: 3.5rem; border-radius: 0.75rem; }
	.avatar { display: block; width: 2.25rem; height: 2.25rem; flex: none; border-radius: 50%; overflow: hidden; }
	.result { display: grid; flex: 1; min-width: 0; }
	.result strong { font-size: var(--t-14); font-weight: 650; }
	.result small { color: var(--muted); font-size: var(--t-12-8); }
</style>
