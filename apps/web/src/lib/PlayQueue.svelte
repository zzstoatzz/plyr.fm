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
	import { toast } from './toast.svelte';
	import { artistName, clock, trackHref } from './tracks';
	import { trackArtwork } from '@plyr/next-core/artwork';
	import { explicitEnd, queueChunks, type QueueChunk } from '@plyr/next-core/queue-state';
	import { arrange, autoscrollVelocity, dragTarget, type Label, type Row } from '@plyr/next-core/behaviors/reorder';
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
	// everything still to come, in the pieces it arrived in. a jam, or a queue that stays on this page, is one piece
	const chunks: QueueChunk[] = $derived(!player.localMode ? queueChunks(queueState) : start < player.queue.length ? [{ at: start, end: player.queue.length }] : []);
	/** Counted from the end, so a piece keeps its id while the ones before it play out. */
	const ids = $derived.by(() => {
		const seen = new Map<string, number>();
		return chunks.toReversed().map(chunk => {
			if (chunk.tail) return chunk.tail === 'generated' ? 'queue-keep' : 'queue-continuation';
			const source = `queue-${!player.localMode && queueState.entries[chunk.at]?.from?.id || 'picks'}`, before = seen.get(source) ?? 0;
			seen.set(source, before + 1);
			return before ? `${source}-${before}` : source;
		}).reverse();
	});
	/** Every piece has its own clear; a jam's queue, or one that stays on this page, is cleared whole. */
	const pieced = $derived(!player.localMode && player.canEditPublicQueue);
	const nothingNext = $derived(!chunks.length);
	const wash = $derived(player.current && !player.liveStation ? trackArtwork(player.current) : undefined);
	// keep playing can run to dozens of tracks: show a few so the suggestions stay in reach, the rest on request
	const continuationPreview = 5;
	let continuationOpen = $state(false);
	const shownEnd = (chunk: QueueChunk) => !chunk.tail || continuationOpen || chunk.end - chunk.at <= continuationPreview + 1 ? chunk.end : chunk.at + continuationPreview;
	const called = (chunk: QueueChunk) => player.localMode ? 'up next' : chunk.tail === 'generated' ? 'keep playing' : chunk.label === undefined ? 'your songs' : `from ${chunk.label}`;
	let pendingMove: string | undefined;

	function key(index: number) {
		return player.localMode ? index : queueState.entries[index]?.key ?? index;
	}

	function promotes(index: number) {
		return !!tail && index > start && (index === end || index === end + 1);
	}

	interface Drag { index: number; pointer: number; queue: typeof player.queue; y: number; scroll: number; offset: number; to: number; rows: Row[]; heads: Label[]; shifts: number[]; labels: number[]; nodes: HTMLElement[]; from: number; scroller: HTMLElement; frame?: number; clientY: number }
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
		// each heading goes along with the rows under it. picks stay picks; a row from the list at the end that passes its heading joins them
		const heads = [...document.querySelectorAll<HTMLElement>('.upcoming-list [data-at]')].map((node): Label => {
			const at = nodes.findIndex(row => Number(row.dataset.queueIndex) >= Number(node.dataset.at));
			return { at, top: node.getBoundingClientRect().top, wall: 'tail' in node.dataset };
		});
		drag = { index: current.index, from, to: from, pointer: current.pointer, queue: player.queue, y: current.y, clientY: event.clientY, scroll: scroller.scrollTop, offset: 0,
			rows: rects.map(rect => ({ top: rect.top, height: rect.height + gap })), heads, shifts: nodes.map(() => 0), labels: heads.map(() => 0), nodes, scroller };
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
		const { offset, to } = dragTarget(current.rows, current.from, raw, current.heads);
		if (to === current.to) { drag = { ...current, offset, clientY }; return; }
		navigator.vibrate?.(5);
		drag = { ...current, offset, to, clientY, ...arrange(current.rows, current.from, to, current.heads) };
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
		const key = name(lifted);
		// rows and labels glide from where the drag drew them to where the list put them, the lifted row easing back down
		glide(() => {
			if (!apply || current.to === current.from || player.queue !== current.queue) return;
			const target = Number(current.nodes[current.to]?.dataset.queueIndex);
			if (Number.isInteger(target)) { player.move(current.index, target); reorderHint.dismiss(); }
		}, (node, dy) => {
			if (name(node) !== key) return false;
			node.animate([{ transform: `translateY(${dy}px) scale(1.02)`, boxShadow, borderColor, backgroundColor, zIndex: 2 },
				{ transform: 'none', boxShadow: '0 0 0 transparent', borderColor: 'transparent', backgroundColor: 'transparent', zIndex: 2 }], springAnimation('snap'));
			return true;
		});
	}

	/** Makes a change to the list, then lets everything that stays glide from where it was. A heading that wasn't there fades in. */
	function glide(change: () => void, own?: (node: HTMLElement, dy: number) => boolean) {
		const before = new Map([...movable()].map(node => [name(node), node.getBoundingClientRect().top]));
		change();
		void tick().then(() => {
			if (reducedMotion()) return;
			const seen = (top: number) => top > -80 && top < innerHeight + 80;
			const moves = [...movable()].map(node => ({ node, was: before.get(name(node)), top: node.getBoundingClientRect().top }));
			for (const { node, was, top } of moves) {
				if (own?.(node, was === undefined ? 0 : was - top)) continue;
				if (was === undefined) { if (node.matches('.queue-head')) node.animate([{ opacity: 0 }, { opacity: 1 }], springAnimation('snap')); }
				else if (Math.abs(was - top) > 0.5 && (seen(was) || seen(top))) node.animate([{ transform: `translateY(${was - top}px)` }, { transform: 'none' }], springAnimation('snap'));
			}
		});
	}

	const keepPlayingSays = (on: boolean) => on ? 'keeps playing when your queue ends' : 'stops when your queue ends';
	function toggleKeepPlaying() {
		const on = !player.continuesPlaying;
		glide(() => player.setKeepPlaying(on));
		toast.add(keepPlayingSays(on), 'success', 4000, undefined, 'keep playing');
	}

	async function clearChunk(chunk: QueueChunk, opener: HTMLButtonElement) {
		const focused = document.activeElement === opener;
		const place = [...document.querySelectorAll('.chunk-clear')].indexOf(opener);
		glide(() => player.clearChunk(chunk));
		await tick();
		if (!focused || opener.isConnected) return;
		// a keyboard goes on from the piece that took this one's place
		const left = [...document.querySelectorAll<HTMLElement>('.chunk-clear')];
		(left[Math.min(place, left.length - 1)] ?? document.querySelector<HTMLElement>('.keep'))?.focus();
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

	function headShift(at?: number) {
		const y = drag?.labels[chunks.findIndex(chunk => chunk.at === at)];
		return y ? `transform: translateY(${y}px)` : '';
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
		if (typeof entryKey === 'string' && document.activeElement === opener) pendingMove = entryKey;
		player.move(index, index - 1);
	}

	// a row that moves to another piece is drawn anew, so a keyboard follows it there
	$effect(() => {
		const { entries } = queueState;
		const moved = pendingMove;
		pendingMove = undefined;
		if (!moved || !entries.some(entry => entry.key === moved) || document.activeElement !== document.body) return;
		const row = document.querySelector(`li[data-queue-key=${CSS.escape(moved)}]`);
		row?.querySelector<HTMLButtonElement>('.move:not(:disabled), .cover')?.focus();
	});
</script>

{#snippet addSongs()}<a class="add-songs" href={resolve('/search')}><span class="tile"><Icon name="add" size={20} /></span>add songs</a>{/snippet}

<section aria-label="Queue" class="queue" class:rail={!!close}>
	{#if wash}<div class="wash" aria-hidden="true" style:--wash={`url("${wash}")`}></div>{/if}
	<header>
		<h1>{jam ? 'jam queue' : 'queue'}</h1>
		<div class="actions">
			{#if jam || player.current && player.canEditPublicQueue}
				<JamButton size={18} toStart />
			{/if}
			{#if player.current && !player.liveStation}
				{#if player.canShuffle}<button class="icon-button" type="button" aria-label="shuffle up next" title="shuffle up next" onclick={() => player.shuffle()}><Icon name="shuffle" size={18} /></button>{/if}
				{#if pieced}<button class="icon-button keep" type="button" aria-label="keep playing" aria-pressed={player.continuesPlaying} title="keep playing: {player.continuesPlaying ? 'on' : 'off'}, {keepPlayingSays(player.continuesPlaying)}" onclick={toggleKeepPlaying}><Icon name="infinity" size={20} /></button>{/if}
				{#if !pieced && chunks.length}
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
		{:else if nothingNext && jam}
			<section aria-labelledby="jam-next"><div class="queue-head"><h2 id="jam-next">up next</h2></div>{@render addSongs()}</section>
		{:else if nothingNext}
			<p class="empty">{jam ? 'nothing up next.' : 'add a track to hear it next.'}</p>
		{/if}
		{#if jam && !jam.needs}<a class="add-songs" href={resolve('/search')}><span class="tile"><Icon name="add" size={20} /></span>add songs</a>{/if}
		{#if !nothingNext}
		<div class="upcoming-list">
		{#if !reorderHint.seen && player.queue.length - start > 1}
			<div class="hint"><Coachmark dismiss={reorderHint.dismiss} testid="queue-hint"><span class="touch">hold a track to move it, or swipe it away</span><span class="mouse">drag a track to move it</span></Coachmark></div>
		{/if}
		{#each chunks as chunk, at (ids[at])}
			{@const id = ids[at]}
			<section aria-labelledby={id}>
				<div class="queue-head" id="{id}-head" data-at={chunk.at} data-tail={chunk.tail} class:dragging={!!drag} style={headShift(chunk.at)}>
					<h2 {id} class="truncate">{called(chunk)}</h2>
					<!-- keep playing fills itself up again, so it has no count and no clear: its button up top turns it off -->
					{#if chunk.tail !== 'generated'}
						<span class="count">{chunk.end - chunk.at}</span>
						{#if pieced}<button class="chunk-clear" type="button" aria-label="clear {called(chunk)}" onclick={event => void clearChunk(chunk, event.currentTarget)}>clear</button>{/if}
					{/if}
				</div>
				{#if jam && at === 0}{@render addSongs()}{/if}
				{@render rows(chunk)}
			</section>
		{/each}
		</div>
		{/if}
		{#if !nothingNext && player.canEditPublicQueue && !player.privateMode && !player.jam}<QueueSuggestions empty={false} />{/if}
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

{#snippet rows(chunk: QueueChunk)}
	{@const shown = shownEnd(chunk)}
	<ol role="list" use:holdScroll>
		{#each player.queue.slice(chunk.at, shown) as track, offset (key(chunk.at + offset))}
			{@render upcoming(track, chunk.at + offset)}
		{/each}
	</ol>
	{#if shown < chunk.end}
		<button class="more" type="button" onclick={() => { continuationOpen = true; }}>show {chunk.end - shown} more <Icon name="down" size={15} /></button>
	{/if}
{/snippet}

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
			<button class="icon-button move" type="button" aria-label={promote ? `Move ${track.metadata.title} into your songs` : `Move ${track.metadata.title} up`} title={promote ? 'move into your songs' : 'move up'} disabled={index === start} onclick={event => moveUp(index, event.currentTarget)}><Icon name="down" size={16} /></button>
			<button class="icon-button" type="button" aria-label={`Remove ${track.metadata.title}`} onclick={event => dismiss(index, event.currentTarget.closest('li'))}><Icon name="remove" size={16} /></button>
		</div>
{/snippet}

<style>
	.jam { display: flex; align-items: center; gap: 0.8rem; min-width: 0; padding: 0.7rem 0.8rem; border-radius: 0.9rem; background: color-mix(in srgb, var(--accent) 14%, transparent); --ring: color-mix(in srgb, var(--accent) 14%, var(--surface)); }
	.add-songs { display: flex; align-items: center; gap: 0.75rem; padding-block: 0.2rem; color: var(--accent); font-weight: 650; }
	.add-songs:hover { text-decoration: none; }
	.tile { display: grid; place-items: center; width: 2.75rem; height: 2.75rem; border-radius: 0.5rem; background: color-mix(in srgb, var(--accent) 18%, transparent); }
	.add-songs:hover .tile { background: color-mix(in srgb, var(--accent) 28%, transparent); }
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
	.count { font-variant-numeric: tabular-nums; }
	.upcoming-list > section { display: grid; grid-template-columns: minmax(0, 1fr); }
	.queue-head { gap: 0.5rem; justify-content: start; min-width: 0; min-height: 1.6rem; margin-block-end: 0.38rem; }
	.queue-head h2 { min-width: 0; margin: 0; }
	.queue-head .count { flex: none; color: var(--faint); font-size: var(--t-12); font-weight: 500; }
	/* as tall as a finger, without spreading the headings apart */
	.chunk-clear { flex: none; min-height: 2.75rem; margin-block: -0.6rem; margin-inline: auto -0.6rem; padding-inline: 0.6rem; border: 0; background: none; color: var(--accent); font: inherit; font-size: var(--t-13-6); font-weight: 650; cursor: pointer; }
	.chunk-clear:hover { text-decoration: underline; text-underline-offset: 0.2em; }
	.keep[aria-pressed='true'] { color: var(--accent); }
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
</style>
