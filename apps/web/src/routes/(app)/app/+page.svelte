<script lang="ts">
	import { resolve } from '$app/paths';
	import { APP_STORE_URL, LINUX_APP_URL, MAC_APP_URL } from '$lib/app-store';
	import { deviceOf } from '$lib/device';
	import Icon, { type IconName } from '$lib/ui/Icon.svelte';
	import PageTitle from '$lib/ui/PageTitle.svelte';

	const here = deviceOf(navigator.userAgent, navigator.maxTouchPoints);
	const names = { iphone: 'iPhone', mac: 'Mac', windows: 'Windows', linux: 'Linux', android: 'Android' };
	const onPhone = here === 'iphone' || here === 'android';
	// "coming soon" is only news to someone on that system; a device we can't place sees everything
	const unknown = here === 'other';
	const inDesktopApp = 'plyrDesktop' in window;
</script>

<PageTitle name="get the app" />
<svelte:head>
	<meta name="description" content="plyr.fm for iPhone, Mac, Linux and the web. Windows and Android are coming soon." />
</svelte:head>

{#snippet row(name: string, icon: IconName, note: string, href?: string, action?: string, actionIcon?: IconName)}
	<li>
		<Icon name={icon} size={24} own />
		<div>
			<h2>{name}</h2>
			<p class="note">{note}</p>
		</div>
		{#if href}
			{@const leaves = !href.startsWith('/')}
			<a {href} target={leaves && actionIcon === 'external' ? '_blank' : undefined} rel={leaves ? 'noopener' : undefined}>{action}{#if actionIcon}<Icon name={actionIcon} size={16} own />{/if}</a>
		{/if}
	</li>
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
					<a class="hero-pill primary" href={MAC_APP_URL}><Icon name="mac" size={26} own />download for Mac</a>
					<p class="note">needs macOS 14.5 or newer</p>
				{:else if here === 'linux'}
					<a class="hero-pill primary" href={LINUX_APP_URL}><Icon name="linux" size={26} own />download for Linux</a>
					<p class="note">an AppImage for 64-bit Intel and AMD. allow it to run as a program, then open it.</p>
				{:else if here === 'iphone'}
					<!-- Apple's own artwork, unaltered: at least 40px tall, with a quarter of its height kept clear around it -->
					<a class="badge" href={APP_STORE_URL} target="_blank" rel="noopener"><img src="/app-store-badge.svg" alt="Download on the App Store" width="168" height="56" /></a>
				{:else if !unknown}
					<Icon name={here} size={36} own />
					<p>the {names[here]} app is coming soon. until then, plyr.fm works right here in your browser.</p>
				{/if}
			</div>
		</header>
		<ul>
			{#if onPhone}
				{#if here === 'android'}{@render row('iPhone', 'phone', 'on the App Store', APP_STORE_URL, 'open', 'external')}{/if}
				{@render row('Mac', 'mac', 'open plyr.fm/app there to download it')}
			{:else}
				{#if here !== 'mac'}{@render row('Mac', 'mac', 'macOS 14.5 or newer', MAC_APP_URL, 'download', 'download')}{/if}
				{#if unknown}
					{@render row('Windows', 'windows', 'coming soon')}
					{@render row('Linux', 'linux', '64-bit Intel and AMD', LINUX_APP_URL, 'download', 'download')}
				{/if}
				{@render row('iPhone', 'phone', 'on the App Store', APP_STORE_URL, 'open', 'external')}
				{#if unknown}{@render row('Android', 'android', 'coming soon')}{/if}
			{/if}
			{@render row('web', 'globe', inDesktopApp ? 'in any browser' : "you're already here", resolve('/'), 'go home')}
		</ul>
		<p class="credit">Apple, the Apple logo, iPhone and Mac are trademarks of Apple Inc., registered in the U.S. and other countries. App Store is a service mark of Apple Inc.{#if unknown || here === 'windows'}{' '}Windows is a trademark of the Microsoft group of companies.{/if}{#if unknown || here === 'android'}{' '}Android is a trademark of Google LLC. The Android robot is reproduced or modified from work created and shared by Google and used according to terms described in the Creative Commons 3.0 Attribution License.{/if}</p>
	</div>
</section>

<style>
	.get { padding-top: clamp(1.5rem, 10dvh, 6rem); }
	.stack { width: min(100%, 27rem); margin-inline: auto; display: grid; gap: 2.5rem; }
	header { display: grid; justify-items: center; gap: 0.5rem; text-align: center; }
	header p { max-width: 21rem; color: var(--muted); text-wrap: balance; }
	.icon { width: 7rem; height: 7rem; margin-bottom: 0.6rem; border: 1px solid var(--line); border-radius: 22.5%; }
	.yours { display: grid; justify-items: center; gap: 0.75rem; margin-top: 1.25rem; }
	/* at the largest text on a small screen the words go onto a second line */
	.yours .hero-pill { gap: 0.65rem; max-width: 100%; height: auto; min-height: 3.75rem; padding: 0.5rem clamp(1.25rem, 8vw, 2rem); font-size: var(--t-17-6); white-space: normal; }
	.badge img { width: auto; height: 3.5rem; }
	ul { margin: 0; padding: 0; list-style: none; border-block: 1px solid var(--line); }
	li { display: flex; align-items: center; gap: 1rem; min-height: 4.25rem; padding: 0.65rem 0.25rem; }
	li + li { border-top: 1px solid var(--line); }
	li > div { flex: 1; min-width: 0; }
	li > a { display: inline-flex; align-items: center; gap: 0.4rem; min-height: 2.75rem; color: var(--text); font-weight: 700; }
	h2 { font-size: var(--t-16); }
	header .note, .note { color: var(--faint); font-size: var(--t-14); }
	.hero-pill:hover { text-decoration: none; }
	.credit { color: var(--faint); font-size: var(--t-12-8); text-align: center; text-wrap: pretty; }
</style>
