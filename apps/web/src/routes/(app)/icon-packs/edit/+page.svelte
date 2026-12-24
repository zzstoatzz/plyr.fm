<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { ICON_PACK_SCOPE_PARTS, ICON_SLOTS, iconLabel, loadIconPack, missingPair, saveIconPack, type Doodle, type FreshDoodle, type PackDraft } from '@plyr/next-core/icon-packs';
	import { ICON_GROUPS, type SwappableIcon } from '@plyr/next-core/icons';
	import { sayFailure } from '@plyr/next-core/plain-error';
	import { addGrants, auth, grantFailure } from '$lib/auth';
	import Drawing from '$lib/icon-packs/Drawing.svelte';
	import DrawingTray from '$lib/icon-packs/DrawingTray.svelte';
	import { PackEditor } from '$lib/icon-packs/PackEditor.svelte';
	import { wearOurs, wearPack } from '$lib/icon-packs/wearing';
	import { shareLink } from '$lib/share';
	import { toast } from '$lib/toast.svelte';
	import Icon from '$lib/ui/Icon.svelte';
	import Loading from '$lib/ui/Loading.svelte';
	import Sheet from '$lib/ui/Sheet.svelte';

	const editor = new PackEditor();
	let account = $state.raw(auth.getAuth());
	let slot = $state<SwappableIcon>('home');
	let allow = $state<Sheet>();
	let discard = $state<Sheet>();
	let grid = $state<HTMLElement>();
	let busy = $state(false);
	let failed = $state('');
	const picture = $derived(editor.draft?.icons[slot]);
	const name = $derived(editor.draft?.name.trim() ?? '');
	const lonely = $derived(missingPair(slot, item => !!editor.draft?.icons[item]));

	onMount(() => {
		const stop = auth.subscribe(() => { account = auth.getAuth(); });
		void begin();
		return stop;
	});

	async function begin() {
		try { await editor.open(account.did); }
		catch (error) { failed = sayFailure(error, "couldn't load that icon pack. try again in a moment."); return; }
		// back from allowing plyr.fm to save it: carry on with what they asked for
		if (editor.id && page.url.searchParams.has('share') && account.iconPacks) {
			await goto(resolve('/(app)/icon-packs/edit'), { replaceState: true, noScroll: true, keepFocus: true });
			void share();
		}
	}

	const choose = (icon?: Doodle | FreshDoodle) => { failed = ''; void editor.set(slot, icon); };

	function select(next: SwappableIcon) {
		slot = next;
		grid?.querySelector(`[data-slot="${next}"]`)?.scrollIntoView({ block: 'nearest' });
	}
	const step = (by: number) => select(ICON_SLOTS[(ICON_SLOTS.indexOf(slot) + by + ICON_SLOTS.length) % ICON_SLOTS.length]);

	/** clicking an icon anywhere in the app picks it to change; clicking the words beside it still works as usual */
	function pickAround(event: MouseEvent) {
		if (!event.detail || !(event.target instanceof Element) || event.target.closest('.edit, dialog, [popover]')) return;
		const icon = event.target.closest('a, button')?.querySelector<HTMLElement>('[data-icon]');
		const box = icon?.getBoundingClientRect(), found = icon?.dataset.icon as SwappableIcon;
		if (!box || !ICON_SLOTS.includes(found) || event.clientX < box.left - 6 || event.clientX > box.right + 6 || event.clientY < box.top - 6 || event.clientY > box.bottom + 6) return;
		event.preventDefault();
		event.stopPropagation();
		select(found);
	}

	function keys(event: KeyboardEvent) {
		if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || (event.target as Element).closest('input, dialog, [role="slider"]')) return;
		const by = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
		if (by) { event.preventDefault(); step(by); }
	}

	const comeBack = () => `${resolve('/(app)/icon-packs/edit')}?share=1`;

	async function share() {
		if (!editor.draft || busy) return;
		failed = '';
		if (!name) { failed = 'give your pack a name first.'; return; }
		if ([...name].length > 64) { failed = 'use up to 64 characters for the name.'; return; }
		await editor.keep();
		if (!account.did) { await goto(resolve('/(app)/login') + '?' + new URLSearchParams({ return_to: comeBack() })); return; }
		if (!account.iconPacks || !account.rpc) { allow?.show(); return; }
		busy = true;
		try {
			const uri = await saveIconPack(account.rpc, account.did as never, $state.snapshot(editor.draft) as PackDraft, (saved, doodle) => { void editor.set(saved, doodle); });
			const pack = await loadIconPack(uri);
			await editor.drop();
			if (pack) await wearPack(pack);
			const [, , did, , rkey] = uri.split('/'), path = resolve('/(app)/icon-packs/[did]/[rkey]', { did, rkey });
			await goto(path);
			if (await shareLink(name, path) === 'copied') toast.success('link copied. anyone can wear it now.');
		} catch (error) { failed = sayFailure(error, "couldn't share your pack. everything is still here. try again."); }
		finally { busy = false; }
	}

	async function permit() {
		busy = true;
		failed = '';
		try { await addGrants(ICON_PACK_SCOPE_PARTS, comeBack()); }
		catch (error) { failed = grantFailure(error) ?? ''; busy = false; }
	}

	async function throwAway() {
		await editor.drop();
		wearOurs();
		await goto(resolve('/(app)/icon-packs'));
	}
</script>

<svelte:document onclickcapture={pickAround} onkeydown={keys} />
<svelte:head><title>change icons · plyr.fm</title></svelte:head>
<section class="page-content edit">
	<div class="bar">
		<a class="icon-button" href={resolve('/(app)/icon-packs')} aria-label="icon packs"><Icon name="back" size={20} /></a>
		{#if editor.draft}
			<input type="text" aria-label="pack name" autocomplete="off" bind:value={editor.draft.name} onchange={() => editor.keep()} />
			{#if editor.id}<button type="button" class="icon-button" aria-label="delete these changes" onclick={() => discard?.show()}><Icon name="trash" size={19} /></button>
				<button type="button" class="hero-pill primary" disabled={busy || !editor.count} onclick={share}>{busy ? 'sharing…' : 'share'}</button>{/if}
		{:else}<h1>change icons</h1>{/if}
	</div>
	{#if failed || editor.stuck}<p class="note" role="alert">{failed || "this browser won't save your pack. share it before you leave."}</p>
	{:else if lonely}<p class="note" role="status">{iconLabel(slot)} shows once {iconLabel(lonely)} has a drawing too.</p>
	{:else}<p class="note">pick an icon<span class="around">, here or around the app</span>, then pick a drawing.</p>{/if}
	{#if editor.draft}
		<div class="work">
			<div bind:this={grid}>
				{#each ICON_GROUPS as group (group.name)}
					<h2>{group.name}</h2>
					<div class="cells">
						{#each group.icons as item (item)}
							{@const drawn = editor.draft.icons[item]}
							<button type="button" data-slot={item} class:drawn aria-pressed={slot === item} aria-label={`change ${iconLabel(item)}`} onclick={() => { slot = item; }}>
								<span class="mark">{#if drawn}<Drawing picture={drawn} slot={item} size={44} />{:else}<Icon name={item} size={26} own />{/if}</span>
								<span class="truncate">{iconLabel(item)}</span>
							</button>
						{/each}
					</div>
				{/each}
			</div>
			<section class="tray" aria-label={`drawings for ${iconLabel(slot)}`}>
				<header>
					{#if picture}<Drawing {picture} {slot} size={32} />{:else}<Icon name={slot} size={24} own />{/if}
					<strong>{iconLabel(slot)}</strong>
					<button type="button" class="icon-button" aria-label="previous icon" onclick={() => step(-1)}><Icon name="back" size={19} /></button>
					<button type="button" class="icon-button" aria-label="next icon" onclick={() => step(1)}><Icon name="chevron" size={19} /></button>
				</header>
				<DrawingTray did={account.did} {slot} current={picture} onpick={choose} onreset={() => choose()} />
			</section>
		</div>
	{:else if editor.gone}<p>that icon pack is gone. <a href={resolve('/(app)/icon-packs')}>pick another</a></p>
	{:else if !failed}<Loading label="loading icon pack" />{/if}
</section>
<Sheet bind:this={allow} title="one more permission" {busy}>
	<div class="ask">
		<p>plyr.fm needs your ok to add drawings and icon packs to your account. your pack will be here when you come back.</p>
		{#if failed}<p role="alert">{failed}</p>{/if}
		<button type="button" class="hero-pill primary" disabled={busy} onclick={permit}>{busy ? 'opening…' : 'continue'}</button>
	</div>
</Sheet>
<Sheet bind:this={discard} title="delete these changes?">
	<div class="ask">
		<p>you'll go back to plyr.fm's icons. anything you already shared stays.</p>
		<button type="button" class="hero-pill primary" onclick={throwAway}>delete</button>
	</div>
</Sheet>

<style>
	.edit { max-width: 68rem; margin-inline: 0; }
	.bar { display: flex; align-items: center; gap: 0.6rem; min-height: 3rem; }
	.bar input { flex: 1; min-width: 0; min-height: 2.9rem; border: 0; border-bottom: 2px solid transparent; background: none; color: var(--text); font-size: 1.6rem; font-weight: 700; }
	.bar input:focus { border-color: var(--accent); outline: 0; }
	.bar .hero-pill { flex: none; }
	.note { margin: 0.3rem 0 1rem; color: var(--faint); font-size: var(--t-14-4); }
	.work { display: grid; grid-template-columns: minmax(0, 1fr) 21.5rem; gap: 1.6rem; align-items: start; }
	h2 { margin: 0 0 0.5rem; color: var(--faint); font-size: var(--t-14); }
	.cells { display: grid; grid-template-columns: repeat(auto-fill, minmax(5.2rem, 1fr)); gap: 0.5rem; margin-bottom: 1.2rem; }
	.cells button { display: grid; justify-items: center; align-content: start; gap: 0.3rem; min-width: 0; padding: 0.7rem 0.2rem 0.55rem; border: 1px solid var(--line); border-radius: 0.85rem; background: none; color: var(--faint); font-size: var(--t-12-8); }
	.cells .drawn { background: var(--surface); color: var(--text); }
	.cells [aria-pressed='true'] { box-shadow: 0 0 0 2px var(--accent); }
	.cells .truncate { max-width: 100%; }
	.mark { display: grid; place-items: center; height: 2.75rem; }
	.tray { position: sticky; top: 1rem; display: flex; flex-direction: column; height: min(37rem, calc(100dvh - var(--dock) - 3rem)); border: 1px solid var(--line); border-radius: 1.1rem; background: var(--surface); }
	.tray header { display: flex; align-items: center; gap: 0.6rem; padding: 0.5rem 0.5rem 0.2rem 1rem; }
	.tray strong { flex: 1; font-size: var(--t-17-6); }
	.ask { display: grid; justify-items: start; gap: 1rem; padding: 0.2rem 1.25rem 0.75rem; }
	.ask p { color: var(--muted); }
	@media (hover: hover) { .cells button:hover { background: var(--raised); } }
	@media (max-width: 900px) {
		.around { display: none; }
		.work { display: block; }
		.edit { padding-bottom: 24rem; }
		.cells { grid-template-columns: repeat(4, minmax(0, 1fr)); }
		.tray { position: fixed; inset: auto 0 0; z-index: 30; height: 22rem; padding-bottom: env(safe-area-inset-bottom); border-width: 1px 0 0; border-radius: 1.5rem 1.5rem 0 0; }
	}
</style>
