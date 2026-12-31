<script lang="ts">
	import { sayFailure } from '@plyr/next-core/plain-error';
	import { onDestroy, onMount, tick } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { replaceState } from '$app/navigation';
	import { albumIdFromUri, playlistIdFromUri, trackIdFromUri, type Track } from '@plyr/next-core/api';
	import { shortDate } from '@plyr/next-core/dates';
	import { noteTooLong, queueWhy, queueWhySource, REPORT_REASONS, ruleSays, ruleWho, type Decision, type QueueCounts, type QueueItem, type QueueOrder, type QueueSource, type QueueState, type SubjectEvent } from '@plyr/next-core/moderation';
	import { api } from '$lib/api';
	import { addGrants, auth, grantFailure } from '$lib/auth';
	import { authConfig, moderationGroupUrl } from '$lib/auth-config';
	import { isModerator, moderation } from '$lib/moderation/client';
	import { player } from '$lib/player.svelte';
	import { toast } from '$lib/toast.svelte';
	import Artwork from '$lib/ui/Artwork.svelte';
	import Loading from '$lib/ui/Loading.svelte';
	import SignInPrompt from '$lib/ui/SignInPrompt.svelte';
	import LoadMore from '$lib/ui/LoadMore.svelte';
	import PlayButton from '$lib/ui/PlayButton.svelte';
	import AgentKeys from '$lib/moderation/AgentKeys.svelte';
	import PageTitle from '$lib/ui/PageTitle.svelte';

	const ORDER_KEY = 'plyr-next:moderation-order';
	const savedOrder = (): QueueOrder => { try { return localStorage.getItem(ORDER_KEY) === 'newest' ? 'newest' : 'oldest'; } catch { return 'oldest'; } };

	let account = $state.raw(auth.getAuth());
	let items = $state<QueueItem[]>([]);
	let cursor = $state<string | undefined>();
	let counts = $state<QueueCounts | null>(null);
	let loading = $state(false);
	let error = $state('');
	let tab = $state<QueueState>('waiting');
	let agents = $state(false);
	let source = $state<QueueSource>('all');
	let order = $state<QueueOrder>(savedOrder());
	let selected = $state<QueueItem | null>(null);
	let history = $state<SubjectEvent[] | null>(null);
	let historyError = $state('');
	let track = $state<Track | null>(null);
	let note = $state('');
	let deciding = $state<Decision | null>(null);
	let decideError = $state('');
	let request: AbortController | undefined;
	let historyRequest: AbortController | undefined;

	const operator = $derived(isModerator(account.did));
	const useGroup = $derived(!operator && !!moderationGroupUrl);
	const granted = $derived(account.moderating && (operator || (useGroup && account.groupProof)));
	const noteLong = $derived(noteTooLong(note));
	let granting = $state(false);
	let detailHeading = $state<HTMLHeadingElement>();
	async function allowQueue() {
		granting = true;
		error = '';
		const group = authConfig.MODERATION_GROUP;
		const grants = useGroup && group ? [...authConfig.MODERATOR_SCOPE_PARTS, group.scope] : authConfig.MODERATOR_SCOPE_PARTS;
		try { await addGrants(grants, `/moderation${page.url.search}`); }
		catch (failure) { console.warn('moderation grant did not start', failure); error = grantFailure(failure) ?? ''; granting = false; }
	}
	onMount(() => {
		if (page.url.searchParams.get('show') === 'done') tab = 'done';
		const stop = auth.subscribe(() => {
			const next = auth.getAuth();
			const changed = next.agent !== account.agent;
			account = next;
			if (!changed) return;
			request?.abort();
			historyRequest?.abort();
			items = [];
			selected = history = counts = null;
			cursor = undefined;
			loading = granting = false;
			agents = false;
			error = note = '';
			void start();
		});
		void start();
		return stop;
	});
	onDestroy(() => { request?.abort(); historyRequest?.abort(); });

	const reasonLabel = (value: string) => REPORT_REASONS.find(option => option.value === value)?.label ?? value;
	function ago(ms: number): string {
		const minutes = Math.max(1, Math.round((Date.now() - ms) / 60_000));
		if (minutes < 60) return `${minutes} min`;
		const hours = Math.round(minutes / 60);
		if (hours < 48) return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
		return `${Math.round(hours / 24)} days`;
	}
	const day = (ms: number) => shortDate(ms);
	const isAccount = (item: QueueItem) => item.subject.startsWith('did:');
	const isTrack = (item: QueueItem) => item.trackTitle !== null && item.subject.includes('.track/') && !item.listType;
	const isList = (item: QueueItem) => !!item.listType;
	const takesDecisions = (item: QueueItem) => isTrack(item) || isList(item);
	function title(item: QueueItem): string {
		if (item.trackTitle) return item.trackTitle;
		if (isAccount(item)) return 'an account';
		if (item.subject.includes('.comment/')) return 'a comment';
		return 'something that was deleted';
	}
	function maker(item: QueueItem): string {
		if (isAccount(item)) return item.trackTitle ? 'account' : item.subject;
		return item.owner?.displayName ?? item.owner?.handle ?? '';
	}
	function closed(item: QueueItem): string {
		const what = (() => {
			switch (item.closedAction) {
				case 'acknowledged': return 'looked at: nothing wrong';
				case 'override_allow': return item.decision === 'allow' ? 'allowed' : 'allowed, since undone';
				case 'override_exclude': return item.decision === 'exclude' ? 'kept off feeds' : 'kept off feeds, since undone';
				default: return 'done';
			}
		})();
		return `${what}${who(item.closedBy, item.closedVia)}`;
	}
	/** `· by the own work rule` for a rule, `· via claude` for an agent key */
	function who(actor: string | null | undefined, via: string | null | undefined): string {
		if (actor?.startsWith('rule:')) return ` · by ${ruleWho(actor.slice(5))}`;
		return via ? ` · via ${via}` : '';
	}
	function happened(event: SubjectEvent): string {
		switch (event.action) {
			case 'reported': return `reported: ${reasonLabel(event.reasonType ?? 'other')}`;
			case 'flagged_by_scan': return event.actor === 'scan:cover' ? 'cover flagged by the image check' : 'matched a recording';
			case 'flagged_by_rule': return 'flagged automatically';
			case 'acknowledged': return 'looked at: nothing wrong';
			case 'override_allow': return 'allowed';
			case 'override_exclude': return 'kept off feeds';
			case 'override_clear': return 'decision undone';
			case 'reopened': return 'put back in the queue';
			case 'label_applied': return `labeled ${event.labelValue}`;
			case 'label_negated': return `label removed: ${event.labelValue}`;
			default: return event.action;
		}
	}

	/** First load: the list, plus the item a link pointed at. */
	async function start() {
		const agent = account.agent;
		await load();
		if (account.agent !== agent) return;
		const wanted = page.url.searchParams.get('item');
		if (!wanted || !account.agent || !granted || error) return;
		const listed = items.find(item => item.subject === wanted);
		if (listed) return open(listed, false);
		for (const state of ['waiting', 'done'] as const) {
			try {
				const found = (await moderation(account.agent, useGroup).queue({ subject: wanted, state })).items[0];
				if (agent !== account.agent) return;
				if (!found) continue;
				if (state === 'done') { tab = 'done'; await load(); }
				if (agent === account.agent && !error) return open(found, false);
				return;
			} catch { return; }
		}
		toast.add("that item isn't in the queue anymore", 'info');
		select(null);
	}

	async function load(more = false) {
		if (!account.agent || !granted) return;
		request?.abort();
		const controller = request = new AbortController();
		loading = true;
		error = '';
		try {
			const result = await moderation(account.agent, useGroup).queue({ cursor: more ? cursor : undefined, state: tab, source: tab === 'waiting' ? source : 'all', order }, controller.signal);
			if (controller.signal.aborted) return;
			items = more ? [...items, ...result.items] : result.items;
			cursor = result.cursor;
			if (result.counts) counts = result.counts;
		} catch (failure) {
			if (!controller.signal.aborted) {
				items = [];
				counts = selected = null;
				cursor = undefined;
				error = sayFailure(failure, 'could not load the queue.');
			}
		} finally {
			if (request === controller) loading = false;
		}
	}

	function setTab(next: QueueState) { agents = false; if (tab === next) return; tab = next; select(null); void load(); }
	function setSource(next: QueueSource) { if (source === next) return; source = next; void load(); }
	function flipOrder() {
		order = order === 'oldest' ? 'newest' : 'oldest';
		try { localStorage.setItem(ORDER_KEY, order); } catch { /* the order just isn't remembered */ }
		void load();
	}

	function select(item: QueueItem | null) {
		selected = item;
		const url = new URL(page.url);
		url.searchParams.delete('show');
		if (item) url.searchParams.set('item', item.subject); else url.searchParams.delete('item');
		replaceState(url, {});
	}

	async function open(item: QueueItem, focus = true) {
		if (!account.agent) return;
		select(item);
		history = null;
		track = null;
		note = '';
		historyError = decideError = '';
		if (focus) { await tick(); detailHeading?.focus(); }
		historyRequest?.abort();
		const controller = historyRequest = new AbortController();
		if (isTrack(item)) void api.track(trackIdFromUri(item.subject)).then(found => { if (selected?.subject === item.subject) track = found; }).catch(() => {});
		try {
			const events = await moderation(account.agent, useGroup).subject(item.subject, controller.signal);
			if (!controller.signal.aborted) history = events;
		}
		catch (failure) { if (!controller.signal.aborted) historyError = sayFailure(failure, 'could not load what happened.'); }
	}

	async function decide(action: Decision) {
		const item = selected;
		if (!item || !account.agent || deciding || noteLong) return;
		const agent = account.agent;
		deciding = action;
		decideError = '';
		try {
			await moderation(account.agent, useGroup).decide(item.subject, action, { reason: note });
			if (account.agent !== agent) return;
			const at = items.findIndex(entry => entry.subject === item.subject);
			if (action === 'override_clear') {
				items = items.map(entry => entry.subject === item.subject ? { ...entry, decision: null } : entry);
				toast.add(`"${title(item)}" undone`, 'success');
				if (selected?.subject === item.subject) selected = { ...item, decision: null };
				return;
			}
			if (action === 'reopened') {
				items = items.filter(entry => entry.subject !== item.subject);
				toast.add(`"${title(item)}" is back in the queue`, 'success');
				if (selected?.subject === item.subject) { select(null); await focusItem(items[Math.min(at, items.length - 1)]?.subject); }
				return;
			}
			items = items.filter(entry => entry.subject !== item.subject);
			if (counts) counts = { waiting: counts.waiting - 1, reports: counts.reports - (item.reported ? 1 : 0), automatic: counts.automatic - (item.reported ? 0 : 1) };
			toast.add(`"${title(item)}" decided`, 'success');
			// they may have moved on to another item while this saved
			if (selected?.subject === item.subject) {
				select(null);
				note = '';
				await focusItem(items[Math.min(at, items.length - 1)]?.subject);
			}
		} catch (failure) {
			// the note stays, so trying again keeps it
			if (account.agent === agent && selected?.subject === item.subject) decideError = sayFailure(failure, "that didn't go through. try again.");
		} finally {
			deciding = null;
		}
	}

	async function focusItem(subject: string | undefined) {
		await tick();
		const target = subject ? document.querySelector<HTMLButtonElement>(`[data-subject="${CSS.escape(subject)}"]`) : null;
		(target ?? document.querySelector<HTMLElement>('h1'))?.focus();
	}
	async function back() {
		const subject = selected?.subject;
		select(null);
		await focusItem(subject);
	}

	const choices: { action: Decision; label: string; detail: string; decision: boolean }[] = [
		{ action: 'acknowledged', label: 'nothing wrong', detail: 'closes it; stays where it is', decision: false },
		{ action: 'override_allow', label: 'allow anyway', detail: 'a cover or licensed; keep it in feeds', decision: true },
		{ action: 'override_exclude', label: 'keep it off feeds', detail: 'out of home, search and radio; its page still works', decision: true }
	];
	const details = (why: QueueItem['why']) => (why?.reason?.trim().split('\n').slice(why.action === 'reported' ? 0 : 1) ?? []).filter(Boolean);
</script>

<PageTitle name="moderation" />

<div class="page-content">
	<header class="top">
		<h1 tabindex="-1">moderation</h1>
	</header>

	{#if moderationGroupUrl}
		<div class="group">
			{#if !granted || error}
				<p>the moderation group reviews private reports. any member can approve new moderators. use your plyr.fm handle to join.</p>
			{/if}
			<a class:hero-pill={!granted || !!error} class:primary={!granted || !!error} href={moderationGroupUrl} target="_blank" rel="noopener noreferrer">{granted && !error ? 'review join requests' : 'request to join'} ↗</a>
		</div>
	{/if}

	{#if !account.ready}
		<Loading label="loading" />
	{:else if !account.did}
		<SignInPrompt to={moderationGroupUrl ? "open the queue once you’re approved" : "see this page"} />
	{:else if !operator && !useGroup}
		<p class="state">only moderators can see this page.</p>
	{:else if !granted}
		<div class="grant">
			<p class="state">{useGroup ? 'already a member? let plyr.fm check your membership and open the queue.' : 'to review reports, let plyr.fm open the queue for you.'} you'll come right back here.</p>
			<button class="hero-pill primary" type="button" disabled={granting} onclick={allowQueue}>{granting ? 'opening…' : 'open the queue'}</button>
			{#if error}<p class="error" role="alert">{error}</p>{/if}
		</div>
	{:else}
		<div class="bar" class:hidden-narrow={selected}>
			<div class="seg" role="group" aria-label="show">
				<button type="button" aria-pressed={!agents && tab === 'waiting'} onclick={() => setTab('waiting')}>waiting{#if counts}<span class="n">{counts.waiting}</span>{/if}</button>
				<button type="button" aria-pressed={!agents && tab === 'done'} onclick={() => setTab('done')}>done</button>
				{#if operator}<button type="button" aria-pressed={agents} onclick={() => { agents = true; select(null); }}>agents</button>{/if}
			</div>
			{#if !agents && tab === 'waiting'}
				<div class="seg" role="group" aria-label="from">
					<button type="button" aria-pressed={source === 'all'} onclick={() => setSource('all')}>all</button>
					<button type="button" aria-pressed={source === 'reports'} onclick={() => setSource('reports')}>reports{#if counts}<span class="n">{counts.reports}</span>{/if}</button>
					<button type="button" aria-pressed={source === 'automatic'} onclick={() => setSource('automatic')}>automatic{#if counts}<span class="n">{counts.automatic}</span>{/if}</button>
				</div>
				<button type="button" class="sort" onclick={flipOrder}>{order === 'oldest' ? 'oldest first' : 'newest first'} <span aria-hidden="true">⇅</span></button>
			{/if}
		</div>

		{#if agents && operator && account.agent}
			<AgentKeys agent={account.agent} />
		{:else}
		<div class="layout" class:open={selected}>
			<section class="queue" aria-label={tab}>
				{#if error}<p class="state" role="alert">{error} <button class="text-button" type="button" onclick={() => load()}>try again</button></p>{/if}
				{#if loading && !items.length}<Loading label="loading the queue" inline />{/if}
				{#if !loading && !error && !items.length}<p class="state">{tab === 'done' ? 'nothing decided yet.' : 'nothing waiting. nice.'}</p>{/if}
				<ul>
					{#each items as item (item.subject)}
						<li>
							<button type="button" class="item" data-subject={item.subject} class:current={selected?.subject === item.subject} onclick={() => open(item)}>
								<span class="thumb"><Artwork src={item.imageUrl ?? undefined} fallbackIcon={isAccount(item) ? 'user' : 'music'} /></span>
								<span class="what">
									<strong class="truncate">{title(item)}</strong>
									{#if maker(item)}<span class="by truncate">{maker(item)}</span>{/if}
									<span class="why truncate">
										{#if tab === 'done'}<span class="tag done">done</span>{closed(item)}
										{:else}<span class="tag" class:report={item.reported}>{item.reported ? 'report' : 'automatic'}</span>{queueWhy(item.why)}{/if}
									</span>
								</span>
								<span class="meta">{#if item.openCount > 1}<b>{item.openCount} times</b>{/if}<small>{ago(item.closedAt ?? item.openedAt)}</small></span>
							</button>
						</li>
					{/each}
				</ul>
				{#if items.length}<LoadMore {cursor} {loading} {error} label="items" load={() => load(true)} />{/if}
			</section>

			{#if selected}
				<section class="detail" aria-label={`review ${title(selected)}`}>
					<button class="text-button back" type="button" onclick={back}>‹ moderation</button>
					<header class="head">
						<span class="cover"><Artwork src={selected.imageUrl ?? undefined} fallbackIcon={isAccount(selected) ? 'user' : 'music'} eager /></span>
						<div class="names">
							<h2 bind:this={detailHeading} tabindex="-1">{title(selected)}</h2>
							{#if maker(selected)}<span class="by">{maker(selected)}</span>{/if}
							{#if isTrack(selected)}
								<a href={resolve('/(app)/track/[id]', { id: trackIdFromUri(selected.subject) })}>open the track</a>
							{:else if selected.listType === 'album'}
								<a href={resolve('/(app)/album/[id]', { id: albumIdFromUri(selected.subject) })}>open the album</a>
							{:else if selected.listType === 'playlist'}
								<a href={resolve('/(app)/playlist/[id]', { id: playlistIdFromUri(selected.subject) })}>open the playlist</a>
							{:else if isAccount(selected)}
								<a href={resolve('/(app)/u/[actor]', { actor: selected.subject })}>open the profile</a>
							{/if}
						</div>
						{#if track}{@const playing = track}<PlayButton context={{ kind: 'tracks', tracks: [playing] }} name={title(selected)} start={() => player.play(playing, [playing])} />{/if}
					</header>
					{#if selected.decision}<p class="subtle">currently {selected.decision === 'allow' ? 'allowed' : 'kept off feeds'}</p>{/if}

					<h3>why it's here</h3>
					<div class="box">
						<span class="k">{queueWhySource(selected.why)}{#if selected.why} · {day(selected.why.createdAt)}{/if}</span>
						<strong>{selected.why?.action === 'reported' ? reasonLabel(selected.why.reasonType ?? 'other') : queueWhy(selected.why)}</strong>
						{#if selected.why?.action === 'reported'}
							{#if details(selected.why).length}<q>{details(selected.why).join(' ')}</q>{:else}<span class="none">no note</span>{/if}
						{:else}
							{#each details(selected.why) as line (line)}<span>{line}</span>{/each}
						{/if}
					</div>

					{#if selected.rule && tab === 'waiting'}
						{@const rule = selected.rule}
						<h3>the rules</h3>
						<div class="box">
							{#if rule.verdict === 'hand_off'}
								<span class="k">no rule fits, so it's yours</span>
								<strong>{rule.note}</strong>
							{:else}
								<span class="k">{ruleWho(rule.rule)}{rule.mode === 'dry_run' ? (rule.rule === 'triage' ? ' · a suggestion, so it waits for you' : ' · trying it out, so it waits for you') : ''}</span>
								<strong>{ruleSays(rule)}</strong>
								<span>{rule.note}</span>
							{/if}
						</div>
					{/if}

					<h3>what happened</h3>
					{#if historyError}<p class="state" role="alert">{historyError}</p>
					{:else if !history}<Loading label="loading what happened" inline />
					{:else}
						<ol class="history">
							{#each history as event (event.id)}
								<li><span>{happened(event)}{who(event.actor, event.via)}</span><small>{day(event.createdAt)}</small>
									{#if event.reason}<q>{event.reason}</q>{/if}</li>
							{/each}
						</ol>
					{/if}

					{#if tab === 'done'}
						<h3>change it</h3>
						<div class="choices">
							{#if selected.decision}
								<button type="button" class="choice" disabled={!!deciding} onclick={() => decide('override_clear')}>
									<strong>{deciding === 'override_clear' ? 'saving…' : 'undo the decision'}</strong><small>puts it back the way it was</small>
								</button>
							{/if}
							<button type="button" class="choice" disabled={!!deciding} onclick={() => decide('reopened')}>
								<strong>{deciding === 'reopened' ? 'saving…' : 'look at it again'}</strong><small>back in the queue; no rule decides it again</small>
							</button>
						</div>
					{:else}
						<h3>decide</h3>
						<div class="choices">
							{#each choices.filter(choice => !choice.decision || takesDecisions(selected!)) as choice (choice.action)}
								<button type="button" class="choice" disabled={!!deciding || noteLong} onclick={() => decide(choice.action)}>
									<strong>{deciding === choice.action ? 'saving…' : choice.label}</strong><small>{choice.detail}</small>
								</button>
							{/each}
						</div>
						<label class="note"><span>note (optional). posted publicly when you allow a track or keep it off feeds</span>
							<textarea bind:value={note} rows="2" disabled={!!deciding} aria-invalid={noteLong}></textarea></label>
						{#if noteLong}<p class="error" role="alert">that note is too long. shorten it a little.</p>{/if}
					{/if}
					{#if decideError}<p class="error" role="alert">{decideError}</p>{/if}
				</section>
			{/if}
		</div>
		{/if}
	{/if}
</div>

<style>
	.group { display: grid; justify-items: start; gap: 1rem; max-width: 48ch; margin-bottom: 1.5rem; line-height: 1.5; }
	.group a:not(.hero-pill) { display: inline-block; padding: 0.65rem 0; text-decoration: underline; text-underline-offset: 0.2em; }
	.top { margin-bottom: 1rem; }
	h1:focus, h2:focus { outline: none; }
	.grant { display: flex; flex-direction: column; align-items: start; gap: 0.5rem; }
	.bar { display: flex; gap: 0.5rem; flex-wrap: wrap; align-items: center; margin-bottom: 1rem; }
	.seg { display: inline-flex; background: color-mix(in srgb, var(--text) 8%, transparent); border-radius: 999px; padding: 0.2rem; gap: 0.1rem; font-size: var(--t-14-4); }
	.seg button { border: 0; background: none; padding: 0.4rem 0.85rem; min-height: 2.25rem; border-radius: 999px; color: var(--muted); display: inline-flex; gap: 0.35rem; align-items: center; white-space: nowrap; }
	.seg button[aria-pressed='true'] { background: var(--surface); color: var(--text); font-weight: 700; box-shadow: 0 1px 2px rgb(0 0 0 / 0.18); }
	.seg .n { color: var(--faint); font-size: var(--t-12-8); }
	.seg button[aria-pressed='true'] .n { color: var(--accent); }
	.sort { border: 1px solid var(--line); background: var(--surface); border-radius: 999px; padding: 0.4rem 0.9rem; min-height: 2.5rem; font-size: var(--t-14-4); white-space: nowrap; }
	@media (min-width: 900px) { .sort { margin-left: auto; } }
	.layout { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1.5rem; }
	@media (min-width: 900px) { .layout.open { grid-template-columns: minmax(0, 26rem) minmax(0, 1fr); } }
	@media (max-width: 899px) { .layout.open .queue, .hidden-narrow { display: none; } }
	ul, ol { list-style: none; margin: 0; padding: 0; }
	.queue ul { display: flex; flex-direction: column; gap: 0.45rem; }
	.item { display: grid; grid-template-columns: 3rem minmax(0, 1fr) auto; align-items: center; gap: 0.75rem; width: 100%; min-height: 3.5rem; padding: 0.6rem 0.75rem; text-align: start; border: 1px solid var(--line); border-radius: 0.9rem; background: var(--surface); }
	.item:hover { background: var(--hover); }
	.item.current { border-color: var(--accent); }
	.thumb { width: 3rem; border-radius: 0.5rem; overflow: hidden; }
	.what { display: flex; flex-direction: column; min-width: 0; gap: 0.05rem; }
	.by { color: var(--muted); font-size: var(--t-14-4); }
	.why { color: var(--faint); font-size: var(--t-13-6); }
	.tag { display: inline-block; font-size: var(--t-12-8); font-weight: 700; padding: 0 0.4rem; border-radius: 0.35rem; margin-right: 0.35rem; background: color-mix(in srgb, var(--text) 9%, transparent); color: var(--muted); }
	.tag.report { background: color-mix(in srgb, var(--accent) 18%, transparent); color: var(--accent); }
	.tag.done { background: color-mix(in srgb, #3aa36a 20%, transparent); color: light-dark(#1d6b40, #8fe0b0); }
	.meta { display: flex; flex-direction: column; align-items: end; flex: none; font-size: var(--t-12-8); }
	small { color: var(--faint); font-size: var(--t-12-8); }
	.detail { display: flex; flex-direction: column; gap: 0.75rem; padding: 1.2rem; border: 1px solid var(--line); border-radius: 1rem; background: var(--surface); }
	@media (max-width: 899px) { .detail { padding: 0; border: 0; background: none; } }
	.head { display: grid; grid-template-columns: 5rem minmax(0, 1fr) auto; gap: 1rem; align-items: center; }
	.cover { width: 5rem; border-radius: 0.7rem; overflow: hidden; }
	.names { display: flex; flex-direction: column; gap: 0.15rem; min-width: 0; }
	.names a { color: var(--accent); font-size: var(--t-14-4); }
	h2 { font-size: 1.25rem; overflow-wrap: anywhere; }
	h3 { font-size: var(--t-13-6); color: var(--muted); font-weight: 600; margin-top: 0.3rem; }
	.box { display: flex; flex-direction: column; gap: 0.25rem; padding: 0.75rem 0.9rem; border: 1px solid var(--line); border-radius: 0.8rem; background: var(--raised); overflow-wrap: anywhere; }
	.box .k { font-size: var(--t-13-6); color: var(--faint); }
	.box q { color: var(--muted); }
	.box .none { color: var(--faint); font-style: italic; }
	.history { display: flex; flex-direction: column; gap: 0.5rem; }
	.history li { display: grid; grid-template-columns: 1fr auto; gap: 0.15rem 0.75rem; }
	.history q { grid-column: 1 / -1; color: var(--muted); font-size: var(--t-14-4); overflow-wrap: anywhere; }
	.choices { display: grid; gap: 0.45rem; }
	@media (min-width: 1200px) { .choices { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
	.choice { display: flex; flex-direction: column; align-items: start; gap: 0.1rem; min-height: 3rem; padding: 0.6rem 0.8rem; border: 1px solid var(--line); border-radius: 0.8rem; background: var(--raised); text-align: start; }
	.choice:hover:not(:disabled) { border-color: var(--accent); }
	.note { display: flex; flex-direction: column; gap: 0.3rem; font-size: var(--t-13-6); color: var(--muted); }
	textarea { width: 100%; font: inherit; font-size: 16px; padding: 0.55rem 0.7rem; border: 1px solid var(--line); border-radius: 0.65rem; background: var(--bg); color: var(--text); resize: vertical; }
	.error { color: var(--danger); font-size: var(--t-13-6); }
	.back { align-self: start; color: var(--accent); }
	@media (min-width: 900px) { .back { display: none; } }
</style>
