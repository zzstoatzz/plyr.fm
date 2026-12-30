<script lang="ts">
	import { reducedMotion, springAnimation } from '$lib/motion';
	import { onMount, tick } from 'svelte';
	import { resolve } from '$app/paths';
	import { auth } from './auth';
	import JamButton from './jam/JamButton.svelte';
	import FaceStack from './jam/FaceStack.svelte';
	import { faces, lookUp } from './account/faces.svelte';
	import { jamRoomPath } from './jam-room';
	import { jamPeople } from '@plyr/next-core/jam-words';
	import { entryOf } from '@plyr/next-core/jam-records';
	import { player } from './player.svelte';
	import { artistName, clock, trackHref } from './tracks';
	import { trackArtwork } from '@plyr/next-core/artwork';
	import { explicitEnd } from '@plyr/next-core/queue-state';
	import { arrange, autoscrollVelocity, dragTarget, type Row, type Split } from '@plyr/next-core/behaviors/reorder';
	import Artwork from './ui/Artwork.svelte';
	import Icon from './ui/Icon.svelte';
	import PlayingWave from './ui/PlayingWave.svelte';
	import QueueSuggestions from './QueueSuggestions.svelte';
	import Coachmark from './Coachmark.svelte';
	import { oneTimeHint } from './hints.svelte';
	let { close }: { close?: () => void } = $props();
	const reorderHint = oneTimeHint('queue.reorder');
	let account = $state.raw(auth.getAuth());
	onMount(() => auth.subscribe(() => { account = auth.getAuth(); }));
	// in a jam the queue is everyone's: who's here on top, and who added each track beside it
	const jam = $derived(player.jam);
	const whose = (did: string) => did === account.did ? 'you' : faces[did]?.name ?? 'someone';
	const adders = $derived(jam?.state && jam.state.queue.length === player.queue.length ? jam.state.queue.map(track => entryOf(track.key)?.did) : []);
	$effect(() => { for (const did of new Set([...jam?.here?.people ?? [], ...adders])) if (did) lookUp(did); });
	const deviceQueue = $derived(account.did && !account.accountSync && !player.privateMode && !player.jam && !player.liveStation);
	const start = $derived(player.index + 1);
	const queueState = $derived(player.snapshot.state);
	const tail = $derived(player.localMode ? undefined : queueState.tail);
	const end = $derived(tail ? Math.max(start, explicitEnd(queueState)) : player.queue.length);
	const picks = $derived(player.queue.slice(start, end));
	const continuation = $derived(player.queue.slice(end));
	const nothingNext = $derived(!picks.length && !(tail && continuation.length));
	const wash = $derived(player.current && !player.liveStation ? trackArtwork(player.current) : undefined);
	let pickList: HTMLOListElement | undefined = $state();
	let continuationHead: HTMLDivElement | undefined = $state();
	// keep playing can run to dozens of tracks: show a few so the suggestions stay in reach, the rest on request
	const continuationPreview = 5;
	let continuationOpen = $state(false);
	const shownContinuation = $derived(continuationOpen || continuation.length <= continuationPreview + 1 ? continuation : continuation.slice(0, continuationPreview));
	let pendingPromotion: { key: string; opener: HTMLButtonElement } | undefined;

	function key(index: number) {
		return player.localMode ? index : queueState.entries[index]?.key ?? index;
	}

	function promotes(index: number) {
		return !!tail && index > start && (index === end || index === end + 1);
	}

	interface Drag { index: number; pointer: number; queue: typeof player.queue; y: number; scroll: number; offset: number; to: number; rows: Row[]; split?: Split; shifts: number[]; label: number; nodes: HTMLElement[]; from: number; scroller: HTMLElement; frame?: number; clientY: number }
	interface Press { index: number; pointer: number; x: number; y: number; touch: boolean; node: HTMLElement; timer?: ReturnType<typeof setTimeout> }
	let drag = $state.raw<Drag>();
	let press: Press | undefined;
	let suppressClickUntil = 0;
	let swipe: { index: number; pointer: number; queue: typeof player.queue; x: number; y: number; node: HTMLElement; offset?: number } | undefined;
	const leaving = new Set<HTMLElement>();

	function scrollerOf(node: HTMLElement) {
		return node.closest<HTMLElement>('aside') ?? document.scrollingElement as HTMLElement;
	}

	function pressStart(event: PointerEvent, index: number, handle = false) {
		if (event.button !== 0 || !event.isPrimary || index < start || drag || press) return;
		const target = event.target as Element;
		// A held touch may start on the cover or title too; a mouse drag starting there would fight the link and button.
		if (!handle && event.pointerType !== 'touch' && target.closest('button, a')) return;
		const node = event.currentTarget as HTMLElement;
		press = { index, pointer: event.pointerId, x: event.clientX, y: event.clientY, touch: event.pointerType === 'touch', node: node.closest('li') ?? node };
		if (handle) begin(event);
		else if (press.touch) press.timer = setTimeout(() => { if (press) { navigator.vibrate?.(10); begin(event); } }, 320);
	}

	function begin(event: PointerEvent) {
		const current = press;
		if (!current) return;
		clearTimeout(current.timer);
		// a row still gliding from the last drop is measured where it ends up
		for (const node of movable()) for (const animation of node.getAnimations()) animation.finish();
		const nodes = [...document.querySelectorAll<HTMLElement>('li.upcoming')];
		const from = nodes.findIndex(node => node === current.node);
		if (from < 0) return;
		const scroller = scrollerOf(current.node);
		const rects = nodes.map(node => node.getBoundingClientRect());
		const gap = rects.length > 1 ? Math.max(0, rects[1].top - rects[0].bottom) : 0;
		try { current.node.setPointerCapture(current.pointer); } catch { /* the pointer already ended */ }
		swipe = undefined;
		// The keep playing label splits the list: picks stay picks, and a keep playing row that passes the label joins them.
		const at = nodes.findIndex(node => Number(node.dataset.queueIndex) >= end);
		const label = continuationHead?.getBoundingClientRect();
		const split = at >= 0 && label && (at > 0 || nodes.length > 1) ? { at, top: at === 0 ? label.top : undefined } : undefined;
		drag = { index: current.index, from, to: from, pointer: current.pointer, queue: player.queue, y: current.y, clientY: event.clientY, scroll: scroller.scrollTop, offset: 0,
			rows: rects.map(rect => ({ top: rect.top, height: rect.height + gap })), split, shifts: nodes.map(() => 0), label: 0, nodes, scroller };
		press = undefined;
		drag.frame = requestAnimationFrame(autoscroll);
		track(event.clientY);
	}

	function pressMove(event: PointerEvent) {
		if (drag?.pointer === event.pointerId) { event.preventDefault(); track(event.clientY); return; }
		if (press?.pointer !== event.pointerId) return;
		if (!press.touch && !(event.buttons & 1)) { press = undefined; return; }
		const dx = event.clientX - press.x, dy = event.clientY - press.y;
		if (press.touch) { if (Math.hypot(dx, dy) > 8) { clearTimeout(press.timer); press = undefined; } return; }
		if (Math.abs(dy) > 6 && Math.abs(dy) > Math.abs(dx)) begin(event);
	}

	function track(clientY: number) {
		const current = drag;
		if (!current) return;
		if (current.queue !== player.queue) { endDrag(false); return; }
		const raw = clientY - current.y + current.scroller.scrollTop - current.scroll;
		const { offset, to } = dragTarget(current.rows, current.from, raw, current.split);
		if (to === current.to) { drag = { ...current, offset, clientY }; return; }
		navigator.vibrate?.(5);
		drag = { ...current, offset, to, clientY, ...arrange(current.rows, current.from, to, current.split) };
	}

	function autoscroll() {
		const current = drag;
		if (!current) return;
		const bounds = current.scroller === document.scrollingElement ? { top: 0, bottom: innerHeight } : current.scroller.getBoundingClientRect();
		const velocity = autoscrollVelocity(current.clientY, bounds.top, bounds.bottom);
		if (velocity) { current.scroller.scrollTop += velocity; track(current.clientY); }
		if (drag) drag.frame = requestAnimationFrame(autoscroll);
	}

	function pressEnd(event: PointerEvent, apply: boolean) {
		if (press?.pointer === event.pointerId) { clearTimeout(press.timer); press = undefined; }
		if (drag?.pointer === event.pointerId) endDrag(apply);
	}

	function endDrag(apply: boolean) {
		const current = drag;
		drag = undefined;
		if (!current) return;
		if (current.frame !== undefined) cancelAnimationFrame(current.frame);
		suppressClickUntil = performance.now() + 350;
		const lifted = current.nodes[current.from];
		const { boxShadow, borderColor, backgroundColor } = getComputedStyle(lifted);
		const before = new Map([...movable()].map(node => [name(node), node.getBoundingClientRect().top]));
		if (apply && current.to !== current.from && player.queue === current.queue) {
			const target = Number(current.nodes[current.to]?.dataset.queueIndex);
			if (Number.isInteger(target)) { player.move(current.index, target); reorderHint.dismiss(); }
		}
		// rows and labels glide from where the drag drew them to where the list put them, the lifted row easing back down
		void tick().then(() => {
			if (reducedMotion()) return;
			for (const node of movable()) {
				const was = before.get(name(node));
				const dy = was === undefined ? 0 : was - node.getBoundingClientRect().top;
				if (name(node) === name(lifted)) node.animate([{ transform: `translateY(${dy}px) scale(1.02)`, boxShadow, borderColor, backgroundColor, zIndex: 2 },
					{ transform: 'none', boxShadow: '0 0 0 transparent', borderColor: 'transparent', backgroundColor: 'transparent', zIndex: 2 }], springAnimation('snap'));
				else if (Math.abs(dy) > 0.5) node.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], springAnimation('snap'));
			}
		});
	}

	const movable = () => document.querySelectorAll<HTMLElement>('li.upcoming, .upcoming-list .queue-head');
	const name = (node: HTMLElement) => node.dataset.queueKey ?? node.id;

	function shift(index: number) {
		const current = drag;
		if (!current) return '';
		const at = current.nodes.findIndex(node => Number(node.dataset.queueIndex) === index);
		if (at < 0) return '';
		const y = at === current.from ? current.offset : current.shifts[at];
		return y ? `transform: translateY(${y}px)${at === current.from ? ' scale(1.02)' : ''}` : at === current.from ? 'transform: scale(1.02)' : '';
	}

	function holdScroll(node: HTMLElement) {
		const stop = (event: TouchEvent) => { if (drag) event.preventDefault(); };
		node.addEventListener('touchmove', stop, { passive: false });
		return { destroy: () => node.removeEventListener('touchmove', stop) };
	}

	function swipeStart(event: PointerEvent, index: number) {
		if (event.pointerType !== 'touch' || drag || (event.target as Element)?.closest('button, .drag-handle')) return;
		const node = event.currentTarget as HTMLElement;
		if (leaving.has(node)) return;
		swipe = { index, pointer: event.pointerId, queue: player.queue, x: event.clientX, y: event.clientY, node };
	}

	// The row follows the finger left with a red remove strip behind it, like iOS.
	function swipeMove(event: PointerEvent) {
		const current = swipe;
		if (current?.pointer !== event.pointerId || drag) return;
		const dx = event.clientX - current.x, dy = event.clientY - current.y;
		if (current.offset === undefined) {
			if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) { swipe = undefined; return; }
			if (dx > -10 || Math.abs(dx) <= Math.abs(dy) * 1.5) return;
			if (press) { clearTimeout(press.timer); press = undefined; }
			try { current.node.setPointerCapture(current.pointer); } catch { /* the pointer already ended */ }
			for (const animation of current.node.getAnimations()) animation.finish();
			current.node.classList.add('swiping');
			current.node.parentElement?.classList.add('swiping');
		}
		current.offset = Math.min(0, dx);
		slideTo(current.node, current.offset);
	}

	function slideTo(node: HTMLElement, offset: number) {
		node.style.setProperty('--swipe', `${offset}px`);
		node.style.setProperty('--reveal', `${Math.min(1, Math.max(0, (-offset - 24) / 72))}`);
	}

	function unswipe(node: HTMLElement) {
		node.classList.remove('swiping');
		node.parentElement?.classList.remove('swiping');
		node.style.removeProperty('--swipe');
		node.style.removeProperty('--reveal');
	}

	function settle(node: HTMLElement, offset: number) {
		unswipe(node);
		if (offset && !reducedMotion()) node.animate([{ transform: `translateX(${offset}px)` }, { transform: 'translateX(0)' }], springAnimation('settle'));
	}

	function swipeEnd(event: PointerEvent, index: number) {
		const before = swipe;
		if (before?.pointer !== event.pointerId || drag) { swipe = undefined; return; }
		swipe = undefined;
		const offset = before.offset ?? 0;
		if (before.index !== index || index < start || before.queue !== player.queue || offset > -64) { settle(before.node, offset); return; }
		suppressClickUntil = performance.now() + 350;
		void dismiss(index, before.node, offset);
		reorderHint.dismiss();
	}

	function swipeCancel(event: PointerEvent) {
		const before = swipe;
		if (before?.pointer !== event.pointerId) return;
		swipe = undefined;
		settle(before.node, before.offset ?? 0);
	}


	/** Slides a swiped row the rest of the way out, collapses the gap it leaves, and only then removes it. */
	async function dismiss(index: number, node: HTMLElement | null | undefined, offset = 0) {
		if (!node || reducedMotion()) { if (node) unswipe(node); player.remove(index); return; }
		if (leaving.has(node)) return;
		leaving.add(node);
		const id = player.queue[index]?.id;
		const list = node.parentElement;
		const gap = list ? parseFloat(getComputedStyle(list).rowGap) || 0 : 0;
		const animations: Animation[] = [];
		node.classList.add('leaving');
		try {
			if (offset) {
				slideTo(node, -node.offsetWidth);
				const out = node.animate([{ transform: `translateX(${offset}px)` }, { transform: `translateX(${-node.offsetWidth - 8}px)` }], { duration: 160, easing: 'ease-in', fill: 'forwards' });
				animations.push(out);
				await out.finished;
			}
			const style = getComputedStyle(node);
			const collapse = node.animate([
				{ height: `${node.offsetHeight}px`, paddingBlock: style.paddingBlock, borderBlockWidth: style.borderBlockWidth, marginBottom: '0px', opacity: 1 },
				{ height: '0px', paddingBlock: '0px', borderBlockWidth: '0px', marginBottom: `${-gap}px`, opacity: offset ? 1 : 0 }
			], { ...springAnimation('snap'), fill: 'forwards' });
			animations.push(collapse);
			await collapse.finished;
			// Find the track again: another removal or the next track starting may have shifted it meanwhile.
			const before = player.queue;
			const at = before[index]?.id === id && index >= start ? index : before.findIndex((track, position) => position >= start && track.id === id);
			if (at >= 0) {
				player.remove(at);
				await tick();
				// A jam edit lands when the server echoes it; keep the gap closed until then.
				for (let waited = 0; player.queue === before && waited < 1500; waited += 50) await new Promise(done => setTimeout(done, 50));
			}
		} catch { /* the row left the page mid-animation */ }
		// Index-keyed rows (the local queue) reuse this node for the next track, so put it back.
		for (const animation of animations) animation.cancel();
		node.classList.remove('leaving');
		unswipe(node);
		leaving.delete(node);
	}

	function suppressSwipeClick(event: MouseEvent) {
		if (performance.now() >= suppressClickUntil || event.detail === 0) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		suppressClickUntil = 0;
	}

	function moveUp(index: number, opener: HTMLButtonElement) {
		const entryKey = key(index);
		if (typeof entryKey === 'string' && promotes(index) && document.activeElement === opener) {
			pendingPromotion = { key: entryKey, opener };
		}
		player.move(index, index - 1);
	}

	$effect(() => {
		const { entries } = queueState;
		const pending = pendingPromotion;
		if (!pending) return;
		const index = entries.findIndex(entry => entry.key === pending.key);
		if (index < start || index >= end) return;
		const target = pickList?.querySelector<HTMLButtonElement>(`[data-queue-key=${CSS.escape(pending.key)}] .cover`);
		if (document.activeElement === document.body || document.activeElement === pending.opener) target?.focus();
		pendingPromotion = undefined;
	});
</script>

<section aria-label="Queue" class="queue" class:rail={!!close}>
	{#if wash}<div class="wash" aria-hidden="true" style:--wash={`url("${wash}")`}></div>{/if}
	<header>
		<h1>queue</h1>
		<div class="actions">
			{#if jam || player.current && player.canEditPublicQueue}
				<JamButton size={18} toStart />
			{/if}
			{#if player.current && !player.liveStation}
				{#if player.canShuffle}<button class="icon-button" type="button" aria-label="shuffle up next" title="shuffle up next" onclick={() => player.shuffle()}><Icon name="shuffle" size={18} /></button>{/if}
				{#if picks.length}
					<button class="icon-button" type="button" aria-label="clear your queued tracks" title="clear your queued tracks" onclick={() => player.clear()}><Icon name="trash" size={18} /></button>
				{/if}
			{/if}
			{#if close}<button class="icon-button" type="button" aria-label="Close queue" onclick={close}><Icon name="close" size={18} /></button>{/if}
		</div>
	</header>
	{#if jam}
		{@const people = jam.here?.people ?? [jam.host]}
		{@const count = jam.here?.count ?? people.length}
		<a class="jam" href={jamRoomPath(jam.host, jam.key)}>
			<FaceStack {people} away={jam.here?.away} size={2.1} most={5} />
			<span class="labels"><strong>{jam.host === account.did ? 'your jam' : `${whose(jam.host)}’s jam`}</strong>
				<span class="subtle truncate">{jamPeople(people.map(whose), count)}</span></span>
			<span class="on"><Icon name="down" size={18} /></span>
		</a>
	{/if}
	{#if player.liveStation}
		<p class="state">you’re tuned to {player.liveStation.label} radio.</p>
		<button class="text-button" onclick={() => player.stopRadio()}>leave radio</button>
	{:else if player.current}
		{@const now = player.current}
		{@const nowPlaying = player.playingAnywhere}
		<section class="hero" aria-labelledby="queue-current">
			<button class="hero-cover" class:playing={nowPlaying} type="button" aria-label={`${player.showsPause ? 'Pause' : 'Play'} ${now.metadata.title}`} onclick={() => player.toggle()}>
				<Artwork src={trackArtwork(now)} eager />
				<span class="play hero-play"><Icon name={player.showsPause ? 'pause' : 'play'} size={26} /></span>
			</button>
			<div class="hero-meta">
				<h2 id="queue-current">{#if nowPlaying}<PlayingWave />{/if}now playing</h2>
				<a class="hero-title" href={trackHref(now)}>{now.metadata.title}</a>
				<a class="hero-artist truncate" href={resolve('/(app)/u/[actor]', { actor: now.artist.did })}>{artistName(now)}</a>
				{#if adders[player.index]}<span class="by"><FaceStack people={[adders[player.index]!]} size={1.15} />{whose(adders[player.index]!)} added this</span>{/if}
			</div>
		</section>
		{#if nothingNext && player.canEditPublicQueue && !player.jam}
			<QueueSuggestions empty />
		{:else if nothingNext}
			<p class="empty">add a track to hear it next.</p>
		{:else}
		<div class="upcoming-list">
		{#if !reorderHint.seen && picks.length + continuation.length > 1}
			<div class="hint"><Coachmark dismiss={reorderHint.dismiss} testid="queue-hint"><span class="touch">hold a track to move it, or swipe it away</span><span class="mouse">drag a track to move it</span></Coachmark></div>
		{/if}
		{#if picks.length}
			<section aria-labelledby="queue-picks">
				<div class="queue-head" id="queue-picks-head">
					<h2 id="queue-picks">up next</h2>
					<span class="count">{picks.length}</span>
				</div>
				<ol role="list" bind:this={pickList} use:holdScroll>
					{#each picks as track, offset (key(start + offset))}
						{@render upcoming(track, start + offset)}
					{/each}
				</ol>
			</section>
		{/if}
		{#if tail && continuation.length}
			<section aria-labelledby="queue-continuation">
				<div class="queue-head" id="queue-continuation-head" bind:this={continuationHead} class:dragging={!!drag} style={drag?.label ? `transform: translateY(${drag.label}px)` : ''}>
					<h2 id="queue-continuation">{tail.label}</h2>
					<span class="count">{continuation.length}</span>
				</div>
				<ol role="list" use:holdScroll>
					{#each shownContinuation as track, offset (key(end + offset))}
						{@render upcoming(track, end + offset)}
					{/each}
				</ol>
				{#if shownContinuation.length < continuation.length}
					<button class="more" type="button" onclick={() => { continuationOpen = true; }}>show {continuation.length - shownContinuation.length} more <Icon name="down" size={15} /></button>
				{/if}
			</section>
		{/if}
		</div>
		{#if player.canEditPublicQueue && !player.privateMode && !player.jam}<QueueSuggestions empty={false} />{/if}
		{/if}
	{:else if player.canEditPublicQueue && !player.jam}
		<QueueSuggestions empty />
	{:else}
		<p class="state">your queue is empty.</p>
		<a href={resolve('/')}>browse tracks</a>
	{/if}
	{#if deviceQueue}
		<p class="empty">your queue is saved on this device. <a class="queue-signin" href={resolve('/login?return_to=%2Fqueue')} onclick={close}>sign in again</a> to use it on other devices.</p>
	{/if}
	{#if !player.localMode && player.snapshot.queueError}<p class="state" role="status">{player.snapshot.queueError}</p>{/if}
	{#if player.jam?.error}<p class="state" role="status">{player.jam.error}</p>{/if}
</section>

{#snippet upcoming(track: NonNullable<typeof player.current>, index: number)}
	<li class="row upcoming" class:lifted={drag?.index === index} class:dragging={!!drag} style={shift(index)} data-queue-key={key(index)} data-queue-index={index}
		onclickcapture={suppressSwipeClick} oncontextmenu={event => { if (press?.touch || drag) event.preventDefault(); }}
		onpointerdown={event => { swipeStart(event, index); pressStart(event, index); }} onpointermove={event => { pressMove(event); swipeMove(event); }}
		onpointerup={event => { pressEnd(event, true); swipeEnd(event, index); }} onpointercancel={event => { swipeCancel(event); pressEnd(event, false); }}>
		{@render row(track, index)}
	</li>
{/snippet}

{#snippet row(track: NonNullable<typeof player.current>, index: number)}
		{@const promote = promotes(index)}
		<button class="cover" type="button" aria-label={`Play ${track.metadata.title}`} onclick={() => player.jump(index, true)}>
			<Artwork src={trackArtwork(track)} eager={index - player.index < 8} />
			<span class="play"><Icon name="play" size={18} /></span>
		</button>
		<div class="labels">
			<a class="truncate" href={trackHref(track)}>{track.metadata.title}</a>
			<span class="subtle truncate">{artistName(track)}</span>
		</div>
		{#if adders[index]}<span class="by subtle" role="img" aria-label="{whose(adders[index]!)} added this" title="{whose(adders[index]!)} added this"><span class="truncate">{whose(adders[index]!)}</span><FaceStack people={[adders[index]!]} size={1.4} /></span>
		{:else}<span class="subtle time">{clock(track.metadata.duration_seconds)}</span>{/if}
		<div class="actions">
			<span class="drag-handle" aria-hidden="true" onpointerdown={event => { event.stopPropagation(); pressStart(event, index, true); }}>⠿</span>
			<button class="icon-button move" type="button" aria-label={promote ? `Move ${track.metadata.title} into up next` : `Move ${track.metadata.title} up`} title={promote ? 'move into up next' : 'move up'} disabled={index === start} onclick={event => moveUp(index, event.currentTarget)}><Icon name="down" size={16} /></button>
			<button class="icon-button" type="button" aria-label={`Remove ${track.metadata.title}`} onclick={event => dismiss(index, event.currentTarget.closest('li'))}><Icon name="remove" size={16} /></button>
		</div>
{/snippet}

<style>
	.jam { display: flex; align-items: center; gap: 0.8rem; min-width: 0; padding: 0.7rem 0.8rem; border-radius: 0.9rem; background: color-mix(in srgb, var(--accent) 14%, transparent); --ring: color-mix(in srgb, var(--accent) 14%, var(--surface)); }
	.on { display: grid; rotate: -90deg; color: var(--muted); }
	.by { display: flex; align-items: center; gap: 0.4rem; min-width: 0; font-size: var(--t-12-8); }
	.row .by { flex: 0 1 auto; max-width: 6.5rem; }
	.queue { position: relative; isolation: isolate; display: grid; grid-template-columns: minmax(0, 1fr); gap: 1.1rem; container-type: inline-size; }
	.wash { position: absolute; z-index: -1; inset: 0; overflow: hidden; pointer-events: none; }
	.wash::before { content: ''; position: absolute; inset: -15%; background: var(--wash) center / cover; filter: blur(64px) saturate(1.1); opacity: 0.32;
		-webkit-mask-image: linear-gradient(#000 25%, transparent 65%); mask-image: linear-gradient(#000 25%, transparent 65%); }
	/* the glow covers the top of the page, where the hero is, and fades before the lists so pale covers can't grey them */
	.wash { max-height: 60rem; }
	/* opacity is a number, so light-dark() can't pick it (that left the wash at full strength) */
	:global(:root[data-theme='light']) .wash::before { opacity: 0.2; }
	@media (prefers-color-scheme: light) { :global(:root:not([data-theme='dark'])) .wash::before { opacity: 0.2; } }
	/* the queue page: the wash fills the page edge to edge, the content keeps the page's padding */
	.queue:not(.rail) .wash { inset: calc(-1 * clamp(1rem, 3vw, 2.25rem)); }
	.hero { display: flex; align-items: flex-end; gap: 0.9rem; min-width: 0; }
	.hero-cover { position: relative; flex: none; width: min(9.5rem, 40cqi); padding: 0; border: 0; border-radius: 0.75rem; background: none; box-shadow: 0 0.9rem 2.2rem rgb(0 0 0 / 0.35); }
	.hero-cover .play { border-radius: inherit; }
	@media (hover: hover) { .hero-cover:not(:hover, :focus-visible) .hero-play { opacity: 0; } }
	@media (hover: none) { .hero-cover.playing .hero-play { opacity: 0; } }
	.hero-meta { min-width: 0; display: grid; gap: 0.15rem; }
	.hero-meta h2 { display: flex; align-items: center; gap: 0.4rem; margin: 0; font-size: var(--t-12); color: var(--faint); font-weight: 600; }
	.hero-meta h2 :global(*) { color: var(--accent); }
	.hero-title { font-size: 1.3rem; font-weight: 700; line-height: 1.15; letter-spacing: -0.02em; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 3; line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
	.hero-artist { color: var(--muted); font-size: var(--t-14-4); }
	/* the list sits straight on the wash, no card: rows pull out by their padding so covers line up with the hero */
	.upcoming-list { display: grid; gap: 0.9rem; }
	.upcoming-list ol { margin-inline: -0.45rem; }
	.upcoming-list .row { border-color: transparent; background: none; }
	.upcoming-list .upcoming.lifted { background: var(--raised); }
	.truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.rail { padding: 1rem; min-height: 100%; align-content: start; }
	header, .queue-head { display: flex; justify-content: space-between; align-items: center; }
	.actions { display: flex; align-items: center; }
	h1 { font-size: 1.45rem; letter-spacing: -0.03em; }
	h2, .count { color: var(--muted); font-size: var(--t-14); font-weight: 650; }
	h2 { margin-block-end: 0.55rem; overflow-wrap: anywhere; }
	.count { margin-block-end: 0.55rem; font-variant-numeric: tabular-nums; }
	ol { display: grid; gap: 0.38rem; margin: 0; padding: 0; list-style: none; }
	.row { display: flex; align-items: center; gap: 0.6rem; padding: 0.45rem; min-width: 0; border: 1px solid var(--line); border-radius: 0.7rem; background: var(--raised); }
	.upcoming { position: relative; touch-action: pan-y pinch-zoom; }
	/* a swiped row follows the finger; the red strip rides in from its right edge, and the list clips it sideways only */
	ol:global(.swiping) { overflow-x: clip; }
	.upcoming:global(.swiping) { transform: translateX(var(--swipe, 0px)); }
	.upcoming:global(.swiping)::after { content: 'remove'; position: absolute; inset-block: -1px; left: calc(100% + 1px); width: 100%; display: flex; align-items: center; padding-inline-start: 1rem;
		border-radius: 0.7rem; background: light-dark(#dc2626, #ef4444); color: rgb(255 255 255 / var(--reveal, 0)); font-weight: 700; font-size: var(--t-13-6); }
	.upcoming:global(.leaving) { pointer-events: none; overflow: hidden; }
	.upcoming:global(.leaving.swiping) { overflow: visible; }
	.upcoming { -webkit-touch-callout: none; user-select: none; -webkit-user-select: none; cursor: grab; }
	.upcoming.dragging, .queue-head.dragging { transition: transform var(--spring-snap-ms) var(--spring-snap); }
	.upcoming.dragging { cursor: grabbing; }
	.upcoming.lifted { position: relative; z-index: 2; transition: none; border-color: var(--accent); box-shadow: 0 0.6rem 1.4rem rgb(0 0 0 / 0.25); }
	.drag-handle { display: grid; place-items: center; min-width: 2.25rem; height: 2.75rem; touch-action: none; cursor: grab; color: var(--muted); user-select: none; }
	.drag-handle:active { cursor: grabbing; }
	.cover { border: 0; padding: 0; width: 2.75rem; flex: none; border-radius: 0.35rem; background: none; position: relative; }
	.play { position: absolute; inset: 0; display: grid; place-items: center; background: rgb(0 0 0 / 0.48); color: white; border-radius: inherit; }
	.cover:not(:hover, :focus-visible) .play { opacity: 0; }
	.labels { min-width: 0; flex: 1; display: grid; gap: 0.12rem; font-size: var(--t-14-4); }
	.labels > :first-child { font-weight: 650; }
	.labels span, .time { font-size: var(--t-12); }
	.time { font-variant-numeric: tabular-nums; }
	.move :global(svg) { transform: rotate(180deg); }
	/* move up is for keyboards; pointers drag the row or the handle */
	.move:not(:focus-visible) { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); }
	.queue-signin { color: var(--accent); text-decoration: underline; text-underline-offset: 0.2em; }
	.hint { display: grid; min-height: 3rem; margin-bottom: 0.5rem; }
	.hint .touch { display: none; }
	@media (pointer: coarse) { .hint .touch { display: inline; } .hint .mouse { display: none; } }
	.empty { color: var(--muted); margin: 0; font-size: var(--t-14); }
	.more { justify-self: start; display: inline-flex; align-items: center; gap: 0.35rem; margin-top: 0.4rem; padding: 0.45rem 0.8rem; border: 0; border-radius: 999px; background: var(--hover); color: var(--muted); font-size: var(--t-13-6); font-weight: 650; cursor: pointer; }
	section[aria-labelledby='queue-continuation'] { display: grid; }
</style>
