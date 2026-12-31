<script lang="ts">
	import { resolve } from '$app/paths';
	import { api } from './api';
	import Icon from './ui/Icon.svelte';
	import { profileApp, profileLink } from './profile-link';
	import { SOURCE_LINKS } from '@plyr/next-core/source-links';

	let { onShortcuts }: { onShortcuts?: () => void } = $props();
	let dialog: HTMLDialogElement;
	let totals = $state<Awaited<ReturnType<typeof api.stats>>>();
	let requested = false;
	function open() {
		dialog.showModal();
		if (requested) return;
		requested = true;
		void api.stats().then(value => { totals = value; }).catch(() => { requested = false; });
	}

	const [source, bug] = SOURCE_LINKS;
	const links = [
		{ title: 'status page', detail: '', href: 'https://status.zzstoatzz.io/@plyr.fm', icon: 'info' },
		{ title: source.title, detail: source.host, href: source.href, icon: 'link' },
		{ title: 'documentation', detail: 'docs.plyr.fm', href: 'https://docs.plyr.fm', icon: 'docs' },
		{ title: bug.title, detail: bug.host, href: bug.href, icon: 'info' }
	] as const;

	// plyr.fm's place in the "Apps on the AT Protocol" webring. app.html carries the same links for readers without scripts
	const ring = 'https://webring.space/go/did:plc:pbjvqaziagcyv2vqodldn5op/3n4wyjs5icr25';
	const from = '?from=https%3A%2F%2Fplyr.fm%2F';
	const neighbors = [
		{ title: '← previous', href: `${ring}/prev${from}`, label: 'previous site in the webring' },
		{ title: 'webring', href: 'https://webring.space/ring/felixs.dev/3n4wyjs5icr25', label: 'webring: Apps on the AT Protocol' },
		{ title: 'next →', href: `${ring}/next${from}`, label: 'next site in the webring' }
	];
</script>

<button class="icon-button trigger" type="button" aria-label="Open links menu" aria-haspopup="dialog" onclick={open}>✻</button>
<dialog bind:this={dialog} aria-labelledby="links-title">
	<header>
		<h2 id="links-title">links</h2>
		<form method="dialog"><button class="icon-button" aria-label="Close links"><Icon name="close" size={19} /></button></form>
	</header>
	<nav aria-label="Explore">
		<a class="in-nav" href={resolve('/(app)/radio/[[station]]', {})} onclick={() => dialog.close()}>
			<Icon name="radio" size={21} /><span>radio<small>live station</small></span>
		</a>
		<a class="in-nav" href={resolve('/(app)/stats')} onclick={() => dialog.close()}>
			<Icon name="stats" size={21} /><span>stats</span>
		</a>
		<a class="in-nav" href={resolve('/(app)/atlas')} onclick={() => dialog.close()}>
			<Icon name="atlas" size={21} /><span>atlas</span>
		</a>
		<a href={resolve('/(app)/app')} onclick={() => dialog.close()}>
			<Icon name="download" size={21} /><span>get the app<small>iPhone, Mac and Linux</small></span>
		</a>
		{#if onShortcuts}
			<button type="button" class="keys" onclick={() => { dialog.close(); onShortcuts(); }}>
				<Icon name="keyboard" size={21} /><span>keyboard shortcuts<small>press ?</small></span>
			</button>
		{/if}
		<a href={profileLink('plyr.fm')} target="_blank" rel="noopener noreferrer">
			<Icon name="user" size={21} /><span>profile<small>@plyr.fm on {profileApp()}</small></span>
		</a>
		{#each links as link (link.href)}
			<a href={link.href} target="_blank" rel="noopener noreferrer">
				<Icon name={link.icon} size={21} /><span>{link.title}{#if link.detail}<small>{link.detail}</small>{/if}</span>
			</a>
		{/each}
	</nav>
	{#if totals}<p class="totals">{totals.tracks.toLocaleString()} tracks · {totals.artists.toLocaleString()} artists</p>{/if}
	<p class="legal"><a href={resolve('/(app)/terms')} onclick={() => dialog.close()}>terms</a> · <a href={resolve('/(app)/privacy')} onclick={() => dialog.close()}>privacy</a></p>
	<nav class="ring" aria-label="webring">
		{#each neighbors as link (link.href)}
			<a href={link.href} target="_blank" rel="noopener noreferrer" aria-label={link.label}>{link.title}</a>
		{/each}
	</nav>
</dialog>

<style>
	.trigger { color: var(--accent); font-size: 1.35rem; }
	dialog { width: min(22rem, calc(100% - 2rem)); max-height: 85dvh; margin: max(1rem, env(safe-area-inset-top)) auto auto 1rem; padding: 0.65rem; background: var(--surface); color: var(--text); border: 1px solid var(--line); border-radius: 1rem; }
	dialog::backdrop { background: rgb(0 0 0 / 0.35); }
	header, nav a { display: flex; align-items: center; }
	header { justify-content: space-between; padding-left: 0.65rem; }
	h2 { font-size: var(--t-16); }
	nav :is(a, button) { display: flex; align-items: center; width: 100%; border: 0; background: none; text-align: start; font: inherit; color: inherit; cursor: pointer; }
	nav a, nav button { min-height: 2.75rem; gap: 0.85rem; padding: 0.55rem 0.65rem; border-radius: 0.65rem; }
	nav :is(a, button):hover { background: var(--raised); text-decoration: none; }
	small { display: block; color: var(--muted); }
	.legal { padding: 0.3rem 0.65rem; color: var(--muted); font-size: var(--t-13-6); }
	.legal a { color: inherit; }
	.ring { display: flex; justify-content: space-between; margin-top: 0.3rem; border-top: 1px solid var(--line); color: var(--muted); font-size: var(--t-13-6); }
	.ring a { width: auto; }
	.totals { padding: 0.7rem 0.65rem 0.3rem; border-top: 1px solid var(--line); color: var(--muted); font-size: var(--t-13-6); }
	@media (max-width: 720px), (hover: none) { .keys { display: none !important; } }
	/* the desktop sidebar lists these itself */
	@media (min-width: 721px) { .in-nav { display: none !important; } }
</style>
