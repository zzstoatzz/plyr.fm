<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { resolve } from '$app/paths';
	import type { Track, TrackComment } from '@plyr/next-core/api';
	import { clock } from '$lib/tracks';
	import { PREVIEW_ROWS, commentAuthor, commentRows, emojiOnly, reachedComments } from '@plyr/next-core/timed-comments';
	import { postedAt } from '$lib/listening/format';
	import { player } from '$lib/player.svelte';
	import Artwork from '$lib/ui/Artwork.svelte';
	import { comments } from '$lib/listening/comments';
	import CommentComposer from '$lib/listening/CommentComposer.svelte';
	import { auth } from '$lib/auth';
	import LoadFailed from '$lib/ui/LoadFailed.svelte';
	import Loading from '$lib/ui/Loading.svelte';
	import ReportSheet from '$lib/moderation/ReportSheet.svelte';
	import CommentMenu from '$lib/listening/CommentMenu.svelte';
	import { trackHref } from '$lib/tracks';

	let { track, playFrom }: { track: Track; playFrom?: (seconds: number) => void } = $props();
	let snapshot = $state.raw(comments.snapshot());
	let account = $state.raw(auth.getAuth());
	let busy = $state(false);
	let error = $state('');
	let confirmRemoval = $state<string>();
	let reporting = $state<TrackComment>();
	let reporter = $state<ReportSheet>();
	let reportButton: HTMLButtonElement | undefined;
	async function report(comment: TrackComment, button: HTMLButtonElement) {
		reportButton = button;
		reporting = comment;
		await tick();
		reporter?.show();
	}
	let everything = $state(false);
	let opened = $state<ReadonlySet<string>>(new Set());
	const rows = $derived(commentRows(snapshot.comments, comment => comment.timestamp_ms, comment => comment.text, comment => comment.record.uri)
		.flatMap(row => row.kind === 'pile' && opened.has(row.key) ? row.items.map(item => ({ kind: 'one' as const, key: item.record.uri, item })) : [row]));
	const shown = $derived(everything ? rows : rows.slice(0, PREVIEW_ROWS));
	const pileNames = (items: TrackComment[]) => {
		const names = items.slice(0, 2).map(commentAuthor);
		return items.length > 2 ? `${names.join(', ')} + ${items.length - 2}` : names.join(', ');
	};
	// the comment the playhead is passing, lit like on iOS
	const passing = $derived(player.current?.id === track.id && player.playing
		? reachedComments(snapshot.comments, comment => comment.timestamp_ms, player.position * 1000, undefined, 1)[0] : undefined);

	onMount(() => {
		const id = track.id;
		const unsubscribe = comments.subscribe(id, () => { snapshot = comments.snapshot(id); });
		const stopAuth = auth.subscribe(() => { account = auth.getAuth(); confirmRemoval = undefined; });
		snapshot = comments.snapshot(id); // the page around this one reads them
		return () => { unsubscribe(); stopAuth(); };
	});

	async function remove(comment: TrackComment) {
		if (busy || !account.commenting || account.did !== comment.author.did) return;
		error = '';
		busy = true;
		try {
			await comments.removeComment(track.id, comment);
			confirmRemoval = undefined;
		} catch {
			error = 'could not delete your comment. try again.';
		} finally { busy = false; }
	}
</script>

<CommentComposer {track} />
{#if snapshot.loading}
	<Loading label="loading comments" inline />
{:else if snapshot.error}
	<LoadFailed what="comments" retry={() => comments.loadComments(track.id)} />
{/if}
{#snippet stamp(ms: number, name: string)}
	<button class="time" type="button" disabled={!playFrom} aria-label={`Play from ${clock(ms / 1000)}, comment by ${name}`} onclick={() => playFrom?.(ms / 1000)}>{clock(ms / 1000)}</button>
{/snippet}
{#if snapshot.comments.length}
	<ul>
		{#each shown as row (row.key)}
			{#if row.kind === 'one'}
				{@const comment = row.item}
				{@const mine = account.commenting && account.did === comment.author.did}
				<li class:passing={comment === passing} data-testid="comment-row">
					<span class="face"><Artwork src={comment.author.avatar_url ?? undefined} fallbackIcon="user" /></span>
					<div class="body">
						<div class="row-head">
							<a class="truncate who" href={resolve('/(app)/u/[actor]', { actor: comment.author.did })}>{commentAuthor(comment)}</a>
							{@render stamp(comment.timestamp_ms, commentAuthor(comment))}
							<span class="ago truncate">{postedAt(comment.created_at)}</span>
							{#if mine || (account.agent && account.did !== comment.author.did)}
								<CommentMenu {comment} mine={!!mine} remove={() => { confirmRemoval = comment.record.uri; }} report={button => void report(comment, button)} />
							{/if}
						</div>
						<p class:emoji={emojiOnly(comment.text)}>{comment.text}</p>
						{#if confirmRemoval === comment.record.uri}
							<div class="confirm">
								<span>delete this comment?</span>
								<button class="text-button danger" type="button" disabled={busy} onclick={() => void remove(comment)}>{busy ? 'deleting…' : 'delete'}</button>
								<button class="text-button" type="button" disabled={busy} onclick={() => { confirmRemoval = undefined; }}>keep</button>
							</div>
						{/if}
					</div>
				</li>
			{:else}
				{@const lit = !!passing && row.items.includes(passing)}
				<li class:passing={lit} data-testid="comment-pile">
					<button class="stack" type="button" aria-label={`${row.items.length} people left ${row.text} at ${clock(row.at / 1000)}. Show each`} onclick={() => { opened = new Set([...opened, row.key]); }}>
						{#each row.items.slice(0, 3) as item, index (item.record.uri)}<span style:left={`${index * 0.3125}rem`} style:top={`${index * 0.25}rem`}><Artwork src={item.author.avatar_url ?? undefined} fallbackIcon="user" /></span>{/each}
					</button>
					<div class="body">
						<div class="row-head"><span class="truncate who">{pileNames(row.items)}</span>{@render stamp(row.at, pileNames(row.items))}</div>
						<button class="pile" type="button" aria-label={`Show everyone who left ${row.text}`} onclick={() => { opened = new Set([...opened, row.key]); }}><p class="emoji">{row.text}</p><span class="count">× {row.items.length}</span></button>
					</div>
				</li>
			{/if}
		{/each}
	</ul>
	{#if rows.length > shown.length}<button class="all" type="button" data-testid="comments-show-all" onclick={() => { everything = true; }}>show all {snapshot.comments.length} comments</button>{/if}
{:else if !snapshot.loading && !snapshot.error && !snapshot.enabled}
	<p class="state">the artist hasn’t turned on comments.</p>
{:else if !snapshot.loading && !snapshot.error}
	<p class="state">no comments yet.</p>
{/if}
{#if error}<p role="alert" class="state">{error}</p>{/if}
{#if reporting}<ReportSheet bind:this={reporter} subject={reporting.record.uri} kind="comment" name={commentAuthor(reporting)} owner={commentAuthor(reporting)} returnTo={trackHref(track)} onclose={() => { reporting = undefined; reportButton?.focus(); }} />{/if}

<style>
	ul { display: grid; margin: 0.5rem 0 0; padding: 0; list-style: none; }
	/* the comments-view row from now playing, quieter: face, who, the moment, when, then what they said */
	li { display: flex; gap: 0.75rem; align-items: flex-start; padding-block: 0.5625rem; }
	.face { flex: none; width: 2rem; height: 2rem; border-radius: 50%; overflow: hidden; transition: box-shadow var(--fade-calm); }
	li.passing .face, li.passing .stack span { box-shadow: 0 0 0 2px var(--bg), 0 0 0 4px var(--accent); }
	.body { flex: 1; min-width: 0; display: grid; gap: 0.125rem; }
	.row-head { display: flex; align-items: center; gap: 0.5rem; min-width: 0; min-height: 1.25rem; font-size: var(--t-13-6); }
	.who { min-width: 0; color: var(--text); font-weight: 700; }
	.time { flex: none; margin: -0.75rem -0.25rem; padding: 0.75rem 0.25rem; border: 0; background: none; color: var(--accent); font: inherit; font-weight: 700; font-variant-numeric: tabular-nums; cursor: pointer; }
	.time:disabled { color: var(--muted); cursor: default; }
	.ago { min-width: 0; color: var(--faint); }
	p { margin: 0; font-size: var(--t-16); line-height: 1.375; white-space: pre-wrap; overflow-wrap: anywhere; }
	li.passing p:not(.emoji) { font-weight: 700; }
	p.emoji { font-size: 1.875rem; line-height: 1.1; }
	.stack { position: relative; flex: none; width: 2rem; height: 2rem; padding: 0; border: 0; background: none; cursor: pointer; }
	.stack span { position: absolute; width: 1.5rem; height: 1.5rem; border-radius: 50%; overflow: hidden; border: 2px solid var(--bg); }
	.pile { display: flex; align-items: center; gap: 0.5rem; justify-self: start; padding: 0; border: 0; background: none; color: var(--text); cursor: pointer; }
	.count { color: var(--muted); font-size: var(--t-15); font-weight: 700; font-variant-numeric: tabular-nums; }
	.all { width: 100%; min-height: 2.75rem; margin-top: 0.375rem; border: 0; border-radius: 1.375rem; background: var(--raised); color: var(--text); font-size: var(--t-14); font-weight: 600; cursor: pointer; }
	.all:hover { background: var(--hover); }
	.state { color: var(--muted); }
	.confirm { display: flex; align-items: center; gap: 0.75rem; color: var(--muted); font-size: var(--t-13-6); }
	.danger { color: var(--danger); }
</style>
