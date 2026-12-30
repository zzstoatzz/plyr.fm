<script lang="ts">
	import { resolve } from '$app/paths';
	import { APP_STORE_URL, MAC_APP_URL } from '$lib/app-store';
	import { deviceOf } from '$lib/device';
	import PageTitle from '$lib/ui/PageTitle.svelte';

	const here = deviceOf(navigator.userAgent, navigator.maxTouchPoints);
	const names = { iphone: 'iPhone', mac: 'Mac', windows: 'Windows', linux: 'Linux', android: 'Android' };
	const onPhone = here === 'iphone' || here === 'android';
	const soon = (['windows', 'linux'] as const).filter((device) => device !== here).map((device) => names[device]).join(' and ');
	const inDesktopApp = 'plyrDesktop' in window;
</script>

<PageTitle name="get the app" />
<svelte:head>
	<meta name="description" content="plyr.fm for iPhone, Mac and the web. Windows, Linux and Android are coming soon." />
</svelte:head>

{#snippet appStore()}
	<!-- Apple's own artwork, unaltered: at least 40px tall, with a quarter of its height kept clear around it -->
	<a class="badge" href={APP_STORE_URL} target="_blank" rel="noopener"><img src="/app-store-badge.svg" alt="Download on the App Store" width="144" height="48" /></a>
{/snippet}

{#snippet phones()}
	{#if here !== 'iphone'}
		<li><h2>iPhone</h2>{@render appStore()}</li>
	{/if}
	{#if here !== 'android'}
		<li><h2>Android</h2><span class="soon">coming soon</span></li>
	{/if}
{/snippet}

<section class="page-content get">
	<div class="stack">
		<header>
			<img class="icon" src="/icons/ios-384.png" alt="" width="112" height="112" />
			<h1>get plyr.fm</h1>
			<p>an audio app for independent artists and the people who listen to them.</p>
			<div class="yours">
				{#if inDesktopApp}
					<p>you're in the desktop app.</p>
				{:else if here === 'mac'}
					<a class="hero-pill primary" href={MAC_APP_URL}>download for Mac</a>
					<p class="needs">needs macOS 14.5 or newer</p>
				{:else if here === 'iphone'}
					{@render appStore()}
				{:else if here !== 'other'}
					<p>the {names[here]} app is coming soon. until then, plyr.fm works right here in your browser.</p>
				{/if}
			</div>
		</header>
		<ul>
			{#if onPhone}
				{@render phones()}
				<li>
					<div>
						<h2>computer</h2>
						<p class="here">open plyr.fm/app on your Mac. Windows and Linux are coming soon.</p>
					</div>
				</li>
			{:else}
				{#if here !== 'mac'}
					<li><h2>Mac</h2><a class="hero-pill" href={MAC_APP_URL}>download</a></li>
				{/if}
				<li><h2>{soon}</h2><span class="soon">coming soon</span></li>
				{@render phones()}
			{/if}
			<li>
				<div>
					<h2>web</h2>
					{#if !inDesktopApp}<p class="here">you're already here</p>{/if}
				</div>
				<a class="hero-pill" href={resolve('/')}>go home</a>
			</li>
		</ul>
		<p class="credit">Apple, the Apple logo, iPhone and Mac are trademarks of Apple Inc., registered in the U.S. and other countries. App Store is a service mark of Apple Inc. Android is a trademark of Google LLC.</p>
	</div>
</section>

<style>
	.get { padding-top: clamp(1.5rem, 10dvh, 6rem); }
	.stack { width: min(100%, 27rem); margin-inline: auto; display: grid; gap: 1.75rem; }
	header { display: grid; justify-items: center; gap: 0.5rem; text-align: center; }
	header p { max-width: 21rem; color: var(--muted); text-wrap: balance; }
	.icon { width: 7rem; height: 7rem; margin-bottom: 0.6rem; border: 1px solid var(--line); border-radius: 22.5%; }
	.yours .needs { margin-top: 0.5rem; color: var(--faint); font-size: var(--t-14); }
	.yours { min-height: 3rem; margin-top: 0.75rem; }
	ul { margin: 0; padding: 0; list-style: none; background: var(--surface); border: 1px solid var(--line); border-radius: 1rem; }
	li { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem 1rem; min-height: 4.75rem; padding: 0.85rem 1.25rem; }
	li > :first-child { flex: 1 1 5rem; }
	li + li { border-top: 1px solid var(--line); }
	h2 { font-size: var(--t-17-6); }
	.badge img { width: auto; height: 3rem; }
	.soon { color: var(--faint); }
	.here { color: var(--faint); font-size: var(--t-14); }
	li .hero-pill { background: var(--hover); }
	.hero-pill:hover { text-decoration: none; }
	.credit { color: var(--faint); font-size: var(--t-12-8); text-align: center; text-wrap: pretty; }
</style>
