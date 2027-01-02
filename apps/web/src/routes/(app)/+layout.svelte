<script lang="ts">
	import { reducedMotion } from '$lib/motion';
	import { onMount, untrack } from 'svelte';
	import { afterNavigate, beforeNavigate, goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { createJamCleanup } from '@plyr/next-core/jam-cleanup';
	import { auth, restoreAuth, returningAccount } from '$lib/auth';
	import { authConfig } from '$lib/auth-config';
	import { player } from '$lib/player.svelte';
	import { runSpeedLog } from '$lib/speed-log/switch';
	import Icon from '$lib/ui/Icon.svelte';
	import { holdPage } from '$lib/ui/hold-page';
	import { keepWheel } from '$lib/ui/keep-wheel';
	import { closeOnlyTap } from '$lib/listening/popover';
	import Toasts from '$lib/ui/Toasts.svelte';
	import JamArrivals from '$lib/jam/JamArrivals.svelte';
	import PlayRefusalToast from '$lib/listening/PlayRefusalToast.svelte';
	import LinksMenu from '$lib/LinksMenu.svelte';
	import { mountPrefs, restorePrefs } from '$lib/prefs.svelte';
	import Artwork from '$lib/ui/Artwork.svelte';
	import PdsAudioSheet from '$lib/account/PdsAudioSheet.svelte';
	import TermsPrompt from '$lib/account/TermsPrompt.svelte';
	import AccountMenu from '$lib/account/AccountMenu.svelte';
	import Sheet from '$lib/ui/Sheet.svelte';
	import { pressMenu } from '$lib/listening/press-menu';
	import { oneTimeHint } from '$lib/hints.svelte';
	import { faces, lookUp } from '$lib/account/faces.svelte';
	import { noteNavigation } from '$lib/ui/opened-from';
	import { pdsAudio } from '$lib/account/pds-audio.svelte';
	import { createDockPull } from '$lib/dock-pull';
	import { notifications } from '$lib/notifications.svelte';
	import { navCollapsed, setNavCollapsed } from '$lib/nav';
	import { backCloses } from '$lib/ui/back-closes';
	import '../../app.css';

	let { children } = $props();
	let dialog: HTMLDialogElement;
	let keyboardProxy: HTMLInputElement;
	let shortcutsDialog: HTMLDialogElement;
	let searchReturn: { url: URL; restoreFocus: () => void } | undefined;
	let cancelFocusRestore: (() => void) | undefined;
	const queuePage = $derived(page.url.pathname === resolve('/queue'));
	const queuePanelOpen = $derived(player.queueOpen && !queuePage);
	let NowPlaying = $state<typeof import('$lib/NowPlaying.svelte').default>();
	let nowPlayingView = $state.raw<{ dismiss: () => void }>();
	const hideNowPlaying = () => { player.nowPlaying = false; };
	let loadingNowPlaying: Promise<void> | undefined;
	function preloadNowPlaying() {
		if (NowPlaying || loadingNowPlaying) return;
		loadingNowPlaying = import('$lib/NowPlaying.svelte')
			.then(module => { NowPlaying = module.default; })
			.catch(hideNowPlaying)
			.finally(() => { loadingNowPlaying = undefined; });
	}
	$effect(() => { if (player.nowPlaying) return holdPage(); });
	const pull = createDockPull(() => player.openNowPlaying(), preloadNowPlaying);
	let account = $state.raw(auth.getAuth());
	// a saved sign-in takes a moment to restore: until then the sidebar shows whose it is, not "sign in"
	const returning = auth.getAuth().ready ? null : returningAccount();
	const who = $derived(account.ready || account.did ? account : returning ?? account);
	const did = $derived(who.did);
	const identity = $derived(did ? faces[did] : undefined);
	$effect(() => { if (did) lookUp(did); });
	// the desktop account chip opens the account menu above itself (beside it when the sidebar is collapsed)
	let accountButton = $state<HTMLButtonElement>();
	let accountMenu = $state<HTMLDivElement>();
	let accountMenuOpen = $state(false);
	$effect(() => { if (!did) accountMenuOpen = false; });
	// pressed while the sign-in is restored: the menu opens once there's a session for it
	let menuWanted = false;
	$effect(() => { if (accountMenu && menuWanted) { menuWanted = false; accountMenu.showPopover(); } });
	function placeAccountMenu(event: ToggleEvent) {
		if (event.newState !== 'open' || !accountButton || !accountMenu) return;
		const at = accountButton.getBoundingClientRect();
		accountMenu.style.left = `${collapsed ? at.right + 8 : at.left}px`;
		accountMenu.style.bottom = `${innerHeight - (collapsed ? at.bottom : at.top - 8)}px`;
	}
	// on phones, holding the you tab opens the same menu as a sheet
	let accountSheet = $state<Sheet>();
	const holdHint = oneTimeHint('you-tab.hold');
	const links = [
		{ path: '/', label: 'home', icon: 'home' },
		{ path: '/search', label: 'search', icon: 'search' },
		{ path: '/library', label: 'library', icon: 'library' }
	] as const;
	const explore = [
		{ path: '/radio', label: 'radio', icon: 'radio' },
		{ path: '/atlas', label: 'atlas', icon: 'atlas' },
		{ path: '/stats', label: 'stats', icon: 'stats' }
	] as const;
	const accountPaths = [resolve('/(app)/settings'), resolve('/(app)/portal'), resolve('/(app)/get-paid')] as string[];
	let searchKey = $state('Ctrl K');
	let sidebarKey = $state('Ctrl B');
	let collapsed = $state(navCollapsed());
	// while the width animates, the open layout stays put inside a clipped rail and its words fade,
	// so nothing snaps into the narrow layout (or out of it) halfway through the slide
	let sliding = $state(false);
	let slideEnd: ReturnType<typeof setTimeout> | undefined;
	function toggleSidebar() {
		if (matchMedia('(max-width: 720px)').matches) return;
		accountMenu?.hidePopover();
		const next = !collapsed;
		clearTimeout(slideEnd);
		if (reducedMotion()) {
			sliding = false;
			collapsed = next;
			setNavCollapsed(next);
			return;
		}
		sliding = true;
		setNavCollapsed(next);
		if (!next) collapsed = false;
		slideEnd = setTimeout(() => { collapsed = next; sliding = false; }, 200);
	}
	function openShortcuts() { shortcutsDialog.showModal(); }
	const keyboardGuide = [
		{ action: 'search', keys: ['⌘ or Ctrl', 'K'] },
		{ action: 'jump to search', keys: ['/'] },
		{ action: 'settings', keys: ['⌘ or Ctrl', ','] },
		{ action: 'show or hide the sidebar', keys: ['⌘ or Ctrl', 'B'] },
		{ action: 'queue', keys: ['Q'] },
		{ action: 'play or pause', keys: ['Space'] },
		{ action: 'seek back or forward 10 seconds', keys: ['←', '→'] },
		{ action: 'previous track or restart', keys: ['J'] },
		{ action: 'next track', keys: ['L'] },
		{ action: 'mute or unmute', keys: ['M'] }
	];

	beforeNavigate(() => cancelFocusRestore?.());
	// a sheet on top of now playing takes the press first
	backCloses(() => !!dialog?.open && !document.querySelector('dialog[open]:not(.now-sheet)'), () => nowPlayingView?.dismiss());
	let arrivedInApp = false;
	afterNavigate(navigation => {
		const { from, to, type } = navigation;
		noteNavigation(navigation);
		arrivedInApp = type !== 'enter';
		if (from && dialog?.open) nowPlayingView?.dismiss();
		if (to?.url.pathname !== resolve('/search')) {
			if (searchReturn && searchReturn.url.href === to?.url.href) searchReturn.restoreFocus();
			searchReturn = undefined;
		}
	});

	onMount(() => {
		if (/Mac|iPhone|iPad/.test(navigator.platform)) { searchKey = '⌘K'; sidebarKey = '⌘B'; }
		// until auth settles, keep the prefs app.html painted with: applying the signed-out
		// ones while the session restores flashed a signed-in dark theme to light on reload
		if (account.ready) restorePrefs(account);
		const stopPrefs = mountPrefs();
		let resumed = account.rpc;
		const unsubscribe = auth.subscribe(() => {
			const next = auth.getAuth();
			if (next.ready && (!account.ready || account.did !== next.did || account.agent !== next.agent || account.accountSync !== next.accountSync || account.feedPreferences !== next.feedPreferences)) {
				restorePrefs(next);
			}
			account = next;
			if (resumed === account.rpc) return;
			resumed = account.rpc;
			const owner = account.did;
			const rpc = account.rpc;
			// is everything of yours on your PDS? asked once per sign-in, off the critical path
			if (owner) void pdsAudio.check();
			// tracks gated on the old plyr.fm come over through this session, quietly
			if (owner) { const signedIn = account; void import('$lib/account/legacy-gated').then(({ bringOverLegacy }) => bringOverLegacy(signedIn)).catch(() => {}); }
			if (owner && account.uploadStorage) {
				void import('$lib/upload').then(({ uploadQueue }) => {
					if (auth.getAuth().rpc === rpc) return uploadQueue.resume(owner);
				}).catch(() => {});
			}
		});
		// a jam you hosted takes its space with it when it's over
		endedJams.account();
		const stopEndedJams = auth.subscribe(() => endedJams.account());
		const stop = player.mount();
		const stopSpeedLog = runSpeedLog();
		const stopNotifications = notifications.watch();
		void restoreAuth();
		return () => { stopNotifications(); cancelFocusRestore?.(); unsubscribe(); stopEndedJams(); endedJams.stop(); stop(); stopSpeedLog(); stopPrefs(); };
	});
	const endedJams = createJamCleanup(authConfig).watch(auth.getAuth);
	$effect(() => { endedJams.jam(player.jam); });
	$effect(() => {
		// Queue snapshots, rather than the media clock, trigger checkpoint writes.
		player.snapshot.state;
		player.repeat;
		player.keepPlaying;
		untrack(() => player.save());
	});
	$effect(() => {
		if (player.nowPlaying && !NowPlaying) {
			preloadNowPlaying();
		} else if (player.nowPlaying && !dialog.open) {
			dialog.showModal();
			// Every open starts at the cover: Safari keeps a closed dialog's scroll, which would also cost the cover its flight home.
			dialog.scrollTop = 0;
			if (player.focusNowPlayingSheet) dialog.focus({ preventScroll: true });
		}
		else if (!player.nowPlaying && dialog.open) dialog.close();
	});

	function rememberFocus() {
		const opener = document.activeElement;
		if (!(opener instanceof HTMLElement) || opener === document.body) return () => {};
		const attribute = ['id', 'href', 'aria-label', 'name'].find(key => opener.getAttribute(key));
		const value = attribute && opener.getAttribute(attribute);
		const region = opener.closest('section[aria-labelledby]')?.getAttribute('aria-labelledby');
		const track = opener.closest('[data-track-id]')?.getAttribute('data-track-id');
		const prefix = (region ? `section[aria-labelledby=${CSS.escape(region)}] ` : '')
			+ (track ? `[data-track-id=${CSS.escape(track)}] ` : '');
		const selector = value && `${prefix}${opener.localName}[${attribute}=${CSS.escape(value)}]`;
		return () => {
			if (opener.isConnected) {
				opener.focus({ preventScroll: true });
				return;
			}
			if (!selector) return;
			const restore = (preventScroll: boolean) => {
				const matches = [...document.querySelectorAll<HTMLElement>(selector)].filter(node => node.getClientRects().length > 0);
				const target = matches.length === 1 ? matches[0] : undefined;
				target?.focus({ preventScroll });
				return document.activeElement === target;
			};
			if (restore(true)) return;
			const main = document.getElementById('main');
			if (!main) return;
			// A streamed route can render the opener after navigation completes.
			const observer = new MutationObserver(() => { if (restore(false)) cancel(); });
			const cancel = () => {
				observer.disconnect();
				document.removeEventListener('focusin', cancel);
				document.removeEventListener('pointerdown', cancel);
				cancelFocusRestore = undefined;
			};
			cancelFocusRestore = cancel;
			document.addEventListener('focusin', cancel, { once: true });
			document.addEventListener('pointerdown', cancel, { once: true });
			observer.observe(main, { childList: true, subtree: true });
		};
	}

	async function toggleSearch(close = true) {
		if (page.url.pathname === resolve('/search')) {
			if (close && page.state.shortcutSearch) {
				history.back();
				return;
			}
		} else {
			searchReturn = { url: new URL(page.url), restoreFocus: rememberFocus() };
			await goto(resolve('/search'), { state: { shortcutSearch: true } });
		}
		document.getElementById('search-query')?.focus();
	}

	let queueRequest = player.queueRequest;
	$effect(() => {
		if (player.queueRequest === queueRequest) return;
		queueRequest = player.queueRequest;
		untrack(() => {
			hideNowPlaying();
			if (!queuePage && !player.queueOpen) toggleQueue();
		});
	});

	// iOS Safari opens the keyboard only for a focus() inside the tap, and the search field
	// mounts after navigation. Focus a stand-in now; the field's autofocus takes it over.
	function holdKeyboard(event: MouseEvent) {
		if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
		keyboardProxy.focus({ preventScroll: true });
	}

	// On a phone, opening search leaves the page free to browse; tapping the tab again starts typing, as in the app.
	function searchAgain(event: MouseEvent) {
		if (page.url.pathname !== resolve('/search') || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
		event.preventDefault();
		scrollTo(0, 0);
		document.getElementById('search-query')?.focus({ preventScroll: true });
	}

	function toggleQueue() {
		if (queuePage) {
			player.queueOpen = false;
			if (page.state.toggledQueue || arrivedInApp) history.back();
			else void goto(resolve('/'), { replaceState: true });
		} else if (matchMedia('(max-width: 720px)').matches) {
			void goto(resolve('/queue'), { state: { toggledQueue: true } });
		} else {
			player.queueOpen = !player.queueOpen;
		}
	}

	// a control reached with Tab takes the space bar; one that was only clicked leaves it to play and pause
	let tabbing = true;
	function shortcuts(event: KeyboardEvent) {
		if (event.key === 'Tab') tabbing = true;
		if (event.defaultPrevented || event.isComposing || event.altKey || document.querySelector('dialog[open]:not(.now-sheet), [popover=auto]:popover-open, .menu:popover-open')) return;
		const key = event.key.toLowerCase();
		// now playing covers the page, so only the keys that play are for it
		const covered = !!dialog?.open;
		if (covered && !/^( |arrowleft|arrowright|j|l|m)$/.test(key)) return;
		if (event.repeat && key !== 'arrowleft' && key !== 'arrowright') return;
		if (event.ctrlKey || event.metaKey) {
			if (key === 'k') { event.preventDefault(); void toggleSearch(); }
			else if (key === ',') { event.preventDefault(); void goto(resolve('/settings')); }
			else if (key === 'b' && !(event.target instanceof HTMLElement && event.target.isContentEditable)) { event.preventDefault(); toggleSidebar(); }
			return;
		}
		if (key === 'escape' && page.url.pathname === resolve('/search') && page.state.shortcutSearch) {
			event.preventDefault();
			void toggleSearch();
			return;
		}
		const target = event.target;
		// The browser can dispatch a key from a just-closed dialog before restoring focus.
		const focused = target instanceof Element && !target.closest('dialog:not([open])') ? target : undefined;
		// a slider has no use for the space bar, so it still plays and pauses
		if (focused?.closest('input[type=range], [role=slider]')) { if (key !== ' ') return; }
		else if (focused?.closest('input, select, textarea, [contenteditable]:not([contenteditable=false])')) return;
		if (key === '?') { event.preventDefault(); openShortcuts(); return; }
		if (key === 'q') { event.preventDefault(); toggleQueue(); return; }
		if (key === '/') { event.preventDefault(); void toggleSearch(false); return; }
		if (!player.current && !player.liveStation) return;
		if (event.code === 'Space' || key === ' ') {
			if (tabbing && focused?.closest('button, a, summary')) return;
			event.preventDefault();
			// Firefox presses a focused button as the key comes back up
			addEventListener('keyup', up => up.preventDefault(), { capture: true, once: true });
			player.toggle();
			return;
		}
		if (player.liveStation) return;
		switch (key) {
			case 'arrowleft': event.preventDefault(); player.seek(player.position - 10); break;
			case 'arrowright': event.preventDefault(); player.seek(player.position + 10); break;
			case 'j': event.preventDefault(); player.previous(); break;
			case 'l': event.preventDefault(); void player.next(); break;
			case 'm': event.preventDefault(); player.toggleMute(); break;
		}
	}
</script>

<svelte:window onkeydown={shortcuts} onpointerdowncapture={event => { tabbing = false; closeOnlyTap(event); }} onresize={() => { if (accountMenuOpen) accountMenu?.hidePopover(); }} />
<a class="skip" href="#main">skip to content</a>
<input bind:this={keyboardProxy} class="keyboard-proxy" type="search" tabindex="-1" aria-hidden="true" autocomplete="off" />

<div data-testid="app-frame" class="frame" class:hasPlayer={!!player.current || !!player.jamElsewhere} class:docked={queuePanelOpen} class:collapsed class:sliding>
	<nav aria-label="Main navigation">
		<div class="brand-row">
			<LinksMenu onShortcuts={openShortcuts} /><a class="brand" aria-label="plyr.fm home" href="/">plyr.fm</a>
			<button type="button" class="sidebar-toggle" aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-expanded={!collapsed} onclick={toggleSidebar}>
				<Icon name="sidebar" size={20} stroke={1.6} /><span class="label">{collapsed ? 'expand' : 'collapse'} <kbd>{sidebarKey}</kbd></span>
			</button>
		</div>
		<a class="search-field desktop-only" href="/search" onclick={holdKeyboard} class:active={page.url.pathname === '/search'} aria-current={page.url.pathname === '/search' ? 'page' : undefined}>
			<Icon name="search" size={18} /><span class="label">search</span><kbd aria-hidden="true">{searchKey}</kbd>
		</a>
		{#each links as link (link.path)}
			{@const active = page.url.pathname === link.path}
			<a href={link.path} onclick={link.path === '/search' ? searchAgain : undefined} class:phone-only={link.path === '/search'} class:active aria-current={active ? 'page' : undefined}>
				<Icon name={link.icon} filled={active} size={22} /> <span class="label">{link.label}</span>
			</a>
		{/each}
		{#if did}
			<a href="/upload" class:active={page.url.pathname === '/upload'} aria-current={page.url.pathname === '/upload' ? 'page' : undefined}>
				<Icon name="upload" filled={page.url.pathname === '/upload'} size={22} /><span class="label">upload</span>
			</a>
		{/if}
		{#if did}
			<a class="desktop-only" href="/notifications" class:active={page.url.pathname === '/notifications'} aria-current={page.url.pathname === '/notifications' ? 'page' : undefined}>
				<span class="badged"><Icon name="bell" size={22} />{#if notifications.unread}<i class="new" role="img" aria-label="something new"></i>{/if}</span><span class="label">notifications</span>
			</a>
		{/if}
		<p class="group-label desktop-only" aria-hidden="true">explore</p>
		{#each explore as link (link.path)}
			{@const active = page.url.pathname === link.path}
			<a class="desktop-only" href={link.path} class:active aria-current={active ? 'page' : undefined}>
				<Icon name={link.icon} filled={active} size={22} /><span class="label">{link.label}</span>
			</a>
		{/each}
		<div class="nav-spacer" aria-hidden="true"></div>
		{#if did}
			{#snippet chip()}
				<span class="badged"><span class="profile-avatar"><Artwork src={identity?.avatar} fallbackIcon="user" eager /></span>{#if notifications.unread}<i class="new phone-only" role="img" aria-label="new notifications"></i>{/if}</span>
				<span class="tab-label label">you</span>
				<span class="who"><strong>{identity?.name || (who.handle ? '@' + who.handle : 'your account')}</strong>{#if who.handle && identity?.name}<small>@{who.handle}</small>{/if}</span>
			{/snippet}
			<a href={resolve('/(app)/portal')} class="account phone-only" use:pressMenu={() => { holdHint.dismiss(); accountSheet?.show(); }} oncontextmenu={event => event.preventDefault()} draggable="false" class:active={accountPaths.includes(page.url.pathname)} aria-current={accountPaths.includes(page.url.pathname) ? 'page' : undefined}>{@render chip()}</a>
			<button bind:this={accountButton} type="button" class="account desktop-only" class:open={accountMenuOpen} class:active={accountPaths.includes(page.url.pathname)} aria-current={accountPaths.includes(page.url.pathname) ? 'page' : undefined} popovertarget="account-menu" onclick={() => { menuWanted = !accountMenu; }} aria-expanded={accountMenuOpen}>
				{@render chip()}<span class="updown"><Icon name="switch" size={14} /></span>
			</button>
		{:else}
			<a class="sign-in" href={resolve('/(app)/login') + '?' + new URLSearchParams({ return_to: page.url.pathname + page.url.search })} class:active={page.url.pathname === '/login'}><Icon name="account" size={22} /><span class="label">sign in</span></a>
		{/if}
	</nav>
	{#if account.did}
		<div bind:this={accountMenu} id="account-menu" class="account-menu" popover="auto" onbeforetoggle={placeAccountMenu} ontoggle={event => { accountMenuOpen = event.newState === 'open'; }}>
			{#if accountMenuOpen}<AccountMenu close={() => accountMenu?.hidePopover()} />{/if}
		</div>
		<Sheet bind:this={accountSheet} title="your accounts"><div class="account-sheet"><AccountMenu close={() => accountSheet?.close()} /></div></Sheet>
	{/if}
	<main id="main" tabindex="-1">{@render children()}</main>
	{#if queuePanelOpen}
		<aside data-testid="queue-panel" {@attach keepWheel}>
			{#await import('$lib/PlayQueue.svelte') then { default: Queue }}
				<Queue close={() => { player.queueOpen = false; }} />
			{/await}
		</aside>
	{/if}
</div>

{#if account.did}
	<PdsAudioSheet />
	<TermsPrompt />
{/if}

<Toasts />
<JamArrivals />
<PlayRefusalToast />
{#if player.current || player.jamElsewhere}
	{#await import('$lib/PlayerDock.svelte') then { default: Dock }}<Dock onQueue={toggleQueue} {queuePage} {pull} />{/await}
{/if}
<dialog bind:this={dialog} class="now-sheet" aria-label="Now playing" onclose={hideNowPlaying} oncancel={event => { event.preventDefault(); nowPlayingView?.dismiss(); }}>
	{#if player.nowPlaying && NowPlaying}<NowPlaying bind:this={nowPlayingView} close={hideNowPlaying} {pull} />{/if}
</dialog>
<dialog bind:this={shortcutsDialog} class="shortcuts" aria-labelledby="keyboard-guide-title">
	<header>
		<h2 id="keyboard-guide-title">keyboard shortcuts</h2>
		<form method="dialog"><button class="icon-button" type="submit" aria-label="Close keyboard shortcuts"><Icon name="close" /></button></form>
	</header>
	<dl>
		{#each keyboardGuide as shortcut (shortcut.action)}
			<div><dt>{shortcut.action}</dt><dd>{#each shortcut.keys as key (key)}<kbd>{key}</kbd>{/each}</dd></div>
		{/each}
	</dl>
</dialog>

<style>
	.keyboard-proxy { position: fixed; top: 0; left: 0; width: 1px; height: 1px; padding: 0; border: 0; opacity: 0; font-size: 16px; pointer-events: none; }
	/* --chrome-bottom is the fixed chrome below the page (player dock, phone tabs); a page that fills the viewport sizes itself to 100dvh minus it. */
	.frame { --chrome-bottom: 0px; min-height: 100dvh; display: grid; grid-template-columns: var(--sidebar) minmax(0, 1fr); padding-bottom: var(--chrome-bottom); }
	.frame.hasPlayer { --chrome-bottom: var(--dock); }
	:global(body:has(.frame.hasPlayer)) { --toast-dock: var(--dock); }
	.frame.docked { grid-template-columns: var(--sidebar) minmax(0, 1fr) var(--queue); }
	nav { position: sticky; top: 0; align-self: start; min-height: 100dvh; display: flex; flex-direction: column; gap: 0.125rem; padding: 0.9rem; background: var(--bg); border-right: 1px solid color-mix(in srgb, var(--line) 70%, transparent); }
	nav :is(a, button) { display: flex; align-items: center; gap: 0.75rem; min-height: 2.5rem; padding: 0 0.75rem; border: 0; border-radius: 0.75rem; background: none; color: var(--muted); text-align: start; }
	nav :is(a, button):hover { text-decoration: none; background: var(--raised); }
	nav :is(a, button).active { color: var(--accent); background: color-mix(in srgb, var(--accent) 14%, transparent); font-weight: 700; }
	nav :global(svg) { flex: none; }
	.brand-row { display: flex; align-items: center; min-height: 3.5rem; gap: 0.1rem; margin-bottom: 0.25rem; }
	nav .brand { padding: 0; min-height: 0; font-weight: 900; font-size: 1.7rem; letter-spacing: -1px; color: var(--text); }
	nav .brand:hover { background: none; }
	.profile-avatar { width: 1.375rem; flex: none; border-radius: 50%; overflow: hidden; }
	.profile-avatar :global(svg) { width: 1.375rem; height: 1.375rem; }
	.badged { position: relative; display: flex; flex: none; }
	.new { position: absolute; top: -0.1rem; right: -0.1rem; width: 0.6rem; height: 0.6rem; border-radius: 50%; background: var(--accent); box-shadow: 0 0 0 2px var(--bg); }
	.group-label { padding: 1.1rem 0.75rem 0.35rem; color: var(--faint); font-size: var(--t-12-8); font-weight: 600; line-height: 1; }
	.who { display: none; }
	main { min-width: 0; }
	/* scrolling over the queue never moves the page behind it, even past the queue's ends */
	aside { position: sticky; top: 0; align-self: start; min-width: 0; height: calc(100dvh - var(--dock)); overflow-y: auto; overscroll-behavior: contain; border-left: 1px solid var(--line); background: var(--surface); }
	dialog { width: min(36rem, calc(100% - 2rem)); max-height: calc(100dvh - 2rem); color: var(--text); background: var(--bg); border: 1px solid var(--line); border-radius: 1.2rem; padding: 0; }
	dialog::backdrop { background: rgb(0 0 0 / 0.65); }
	dialog.now-sheet { width: 100%; max-width: 100%; height: 100dvh; max-height: 100dvh; margin: 0; border: 0; border-radius: 0; }
	/* the sheet takes focus only so keys reach it; a ring would ride its top edge as it slides */
	dialog.now-sheet:focus-visible { outline: none; }
	@media (min-width: 721px) {
		nav { height: calc(100dvh - var(--nav-dock, 0px)); min-height: 0; overflow-y: auto; padding: 0.875rem; }
		.frame.hasPlayer { --nav-dock: var(--dock); }
		nav :is(a, button) { font-size: var(--t-15-5); font-weight: 500; }
		nav .phone-only { display: none; }
		nav .search-field { gap: 0.625rem; margin: 0 0 0.75rem; height: 2.5rem; padding: 0 0.625rem 0 0.75rem; background: var(--raised); border: 1px solid color-mix(in srgb, var(--line) 80%, transparent); color: var(--muted); font-size: var(--t-14); }
		nav .search-field kbd { margin-left: auto; padding: 0.2rem 0.375rem; border: 1px solid var(--line); border-radius: 0.375rem; color: var(--muted); font: 500 var(--t-11-2)/1 system-ui, sans-serif; }
		nav .search-field:hover { background: var(--hover); }
		nav .search-field.active { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 45%, transparent); font-weight: 500; }
		.nav-spacer { flex: 1; min-height: 1.5rem; }
		nav .account { gap: 0.625rem; min-height: 3.25rem; padding: 0.5rem 0.625rem; border: 1px solid color-mix(in srgb, var(--line) 80%, transparent); border-radius: 0.875rem; background: var(--surface); }
		nav .account.active, nav .account.open { background: var(--raised); }
		nav button.account { width: 100%; color: var(--text); text-align: start; cursor: pointer; }
		nav .account .updown { display: flex; color: var(--muted); }
		nav .account .profile-avatar, nav .account .profile-avatar :global(svg) { width: 2.125rem; height: 2.125rem; }
		nav .account .tab-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
		.who { display: grid; min-width: 0; flex: 1; line-height: 1.2; }
		.who strong { color: var(--text); font-size: var(--t-14); font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
		.who small { color: var(--faint); font: var(--t-12) system-ui, sans-serif; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
		nav :is(a, button) { white-space: nowrap; }
		.sidebar-toggle { margin-left: auto; width: 2.25rem; justify-content: center; padding: 0; color: var(--faint); }
		.sidebar-toggle .label, .collapsed nav .label { position: absolute; left: calc(100% + 0.5rem); top: 50%; z-index: 1; padding: 0.3rem 0.55rem; border: 1px solid var(--line); border-radius: 0.5rem;
			background: var(--surface); color: var(--text); box-shadow: 0 0.25rem 0.9rem rgb(0 0 0 / 0.16); font: 500 var(--t-13-6)/1.2 system-ui, sans-serif;
			transform: translateY(-50%); opacity: 0; pointer-events: none; transition: opacity var(--fade-quick); }
		.frame:not(.collapsed) .sidebar-toggle .label { top: calc(100% + 0.35rem); left: auto; right: 0; transform: none; }
		.sidebar-toggle .label kbd { margin-left: 0.25rem; color: var(--faint); font: inherit; }
		nav :is(a, button):is(:hover, :focus-visible) > .label { opacity: 1; transition-delay: 0.35s; }
		nav .sidebar-toggle { position: relative; }
		/* sliding: words fade while the rail's width animates; the rail clips whatever is still wider than it */
		nav :is(.brand, .search-field > .label, .search-field kbd, a > .label, .account .who, .group-label, .brand-row :global(.trigger)) { transition: opacity var(--fade-quick) ease-out; }
		.sliding nav { overflow: hidden; }
		.sliding nav :is(.brand, .search-field > .label, .search-field kbd, a > .label, .account .who, .group-label, .brand-row :global(.trigger)) { opacity: 0; transition-duration: 0.1s; }
		.sliding nav .sidebar-toggle .label { display: none; }
		/* the open sidebar names its toggle only on hover; collapsed, every item does */
		.collapsed nav { overflow: visible; z-index: 7; }
		.collapsed nav :is(a, button) { position: relative; }
		.collapsed .brand-row :global(.trigger), .collapsed nav .brand, .collapsed nav .search-field kbd, .collapsed .who, .collapsed .updown { display: none; }
		.collapsed .sidebar-toggle { margin-left: 0; width: 100%; height: 2.5rem; }
		.collapsed nav .search-field { justify-content: center; padding: 0; background: none; border-color: transparent; }
		.collapsed nav .search-field:hover { background: var(--raised); }
		/* collapsed, the account is just the avatar circle */
		.collapsed nav .account, .collapsed nav .account:hover { justify-content: center; min-height: 2.75rem; padding: 0; border: 0; background: none; }
		.collapsed nav .account:hover .profile-avatar { filter: brightness(1.08); }
		.collapsed nav .account .tab-label { width: auto; height: auto; overflow: visible; clip-path: none; }
		.collapsed .group-label { height: 1px; margin: 0.9rem 0.6rem; padding: 0; overflow: hidden; color: transparent; background: var(--line); }
	}
	.account-sheet { padding: 0 0.6rem; }
	.account-menu { position: fixed; inset: auto auto 0 0; width: 17.5rem; overflow: visible; margin: 0; padding: 0.3rem; box-sizing: border-box; background: var(--surface); color: var(--text); border: 1px solid var(--line); border-radius: 0.875rem; box-shadow: 0 1rem 2.5rem rgb(0 0 0 / 0.3); }
	.shortcuts { width: min(30rem, calc(100% - 2rem)); height: fit-content; max-height: calc(100dvh - 2rem); margin: auto; padding: 1rem 1.25rem; border: 1px solid var(--line); border-radius: 1rem; background: var(--surface); }
	.shortcuts header, .shortcuts dl div { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
	.shortcuts h2 { font-size: 1.2rem; }
	.shortcuts dl { margin: 0.45rem 0; }
	.shortcuts dl div { border-top: 1px solid var(--line); padding: 0.45rem 0; }
	.shortcuts dd { margin: 0; display: flex; gap: 0.25rem; flex-shrink: 0; }
	.shortcuts kbd { background: var(--raised); border: 1px solid var(--line); border-radius: 0.35rem; padding: 0.15rem 0.4rem; text-align: center; min-width: 1.65rem; font-size: var(--t-12-8); }
	@media (min-width: 721px) and (max-width: 1199px) {
		.frame.docked { grid-template-columns: var(--sidebar) minmax(0, 1fr); }
		aside { position: fixed; z-index: 8; right: 0; bottom: var(--dock); top: auto; height: auto; max-height: calc(100dvh - var(--dock)); width: min(var(--queue), calc(100vw - var(--sidebar))); box-shadow: 0 0 2rem rgb(0 0 0 / 0.15); }
	}
	@media (max-width: 720px) {
		.frame, .frame.docked { display: block; --chrome-bottom: var(--tabs); }
		.frame.hasPlayer { --chrome-bottom: calc(var(--tabs) + var(--dock)); }
		.brand-row, .nav-spacer, aside, nav .desktop-only { display: none; }
		nav { z-index: 9; position: fixed; inset: auto 0.75rem var(--tab-gap); min-height: 0; height: 4rem; flex-direction: row; align-items: center; gap: 0; padding: 0 0.375rem; border: 1px solid color-mix(in srgb, var(--line) 80%, transparent); border-radius: 2rem; background: color-mix(in srgb, var(--surface) 72%, transparent); -webkit-backdrop-filter: blur(22px) saturate(1.7); backdrop-filter: blur(22px) saturate(1.7); box-shadow: 0 0.625rem 1.875rem rgb(0 0 0 / 0.18); }
		nav :is(a, button) { flex: 1; min-width: 0; flex-direction: column; justify-content: center; gap: 0.125rem; height: 3.375rem; min-height: 0; padding: 0.125rem; border-radius: 1.6875rem; font: 600 var(--t-10-5)/1.2 system-ui, sans-serif; -webkit-tap-highlight-color: transparent; }
		nav :is(a, button) span { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
		nav :is(a, button) .badged { overflow: visible; }
		nav :is(a, button):hover { background: none; }
		nav :is(a, button).active, nav :is(a, button).active:hover { background: color-mix(in srgb, var(--accent) 14%, transparent); font-weight: 700; }
		nav :is(a, button):focus-visible { outline-offset: -3px; }
		nav a.account { -webkit-touch-callout: none; -webkit-user-drag: none; user-select: none; -webkit-user-select: none; }
		dialog:not(.shortcuts) { width: 100%; max-width: 100%; height: 100dvh; max-height: 100dvh; margin: 0; border: 0; border-radius: 0; }
		dialog.now-sheet { overscroll-behavior: contain; }
		.now-sheet::backdrop { background: rgb(0 0 0 / var(--player-backdrop, 0.18)); }
	}
</style>
