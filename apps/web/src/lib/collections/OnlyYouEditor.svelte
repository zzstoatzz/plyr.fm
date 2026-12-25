<script lang="ts">
	import { goto } from '$app/navigation';
	import { untrack } from 'svelte';
	import type { ListDetail } from '@plyr/next-core/api';
	import { sayFailure } from '@plyr/next-core/plain-error';
	import { auth } from '$lib/auth';
	import Icon from '$lib/ui/Icon.svelte';
	import LeaveGuard from '$lib/ui/LeaveGuard.svelte';
	import { onlyYou, playlistSpace } from './only-you';

	// rename, take tracks out, or delete an only-you playlist; every write goes to the owner's space
	let { account, list, saved, close }: { account: ReturnType<typeof auth.getAuth>; list: ListDetail; saved: () => Promise<void>; close: () => void } = $props();
	const pds = untrack(() => playlistSpace(account));
	const rkey = untrack(() => list.record.rkey);
	let guard: LeaveGuard;
	let name = $state(untrack(() => list.metadata.name ?? ''));
	let removed = $state<string[]>([]);
	let confirming = $state(false);
	let busy = $state(false);
	let error = $state('');
	const current = () => auth.getAuth().rpc === account.rpc;
	const changed = $derived(name.trim() !== (list.metadata.name ?? '') || removed.length > 0);

	async function save(event: SubmitEvent) {
		event.preventDefault();
		if (busy || !changed || !name.trim()) return;
		busy = true;
		error = '';
		try {
			if (name.trim() !== (list.metadata.name ?? '')) await pds.rename(rkey, name);
			for (const uri of removed) await pds.remove(rkey, uri);
			if (!current()) return;
			if (account.did) void onlyYou.open(account.did, true);
			await saved();
		} catch (failure) {
			if (current()) error = sayFailure(failure, 'could not save this playlist. try again.');
		} finally { if (current()) busy = false; }
	}

	async function remove() {
		if (busy) return;
		busy = true;
		error = '';
		try {
			await pds.delete(rkey);
			if (!current()) return;
			if (account.did) onlyYou.drop(account.did, list.id);
			await goto('/library');
		} catch (failure) {
			if (current()) { error = sayFailure(failure, 'could not delete this playlist. try again.'); busy = false; }
		}
	}
</script>

<LeaveGuard bind:this={guard} when={changed && !busy} />
<form class="editor" onsubmit={save}>
	<label>playlist name <input bind:value={name} required maxlength="64" disabled={busy} /></label>
	{#if list.members.length}
		<ul aria-label="tracks">
			{#each list.members as member (member.position)}
				{@const gone = removed.includes(member.subject.uri)}
				<li class:gone>
					<span class="title">{member.track?.metadata.title ?? 'track unavailable'}</span>
					<button type="button" class="icon-button" disabled={busy} aria-label={gone ? `keep ${member.track?.metadata.title ?? 'this track'}` : `remove ${member.track?.metadata.title ?? 'this track'}`}
						onclick={() => { removed = gone ? removed.filter(uri => uri !== member.subject.uri) : [...removed, member.subject.uri]; }}>
						<Icon name={gone ? 'refresh' : 'remove'} size={18} />
					</button>
				</li>
			{/each}
		</ul>
	{/if}
	{#if error}<p class="state" role="alert">{error}</p>{/if}
	<div class="buttons">
		<button type="submit" class="text-button save" disabled={busy || !changed || !name.trim()}>{busy ? 'saving…' : 'save'}</button>
		<button type="button" class="text-button" disabled={busy} onclick={() => guard.ask(close)}>cancel</button>
		{#if confirming}
			<button type="button" class="text-button danger" disabled={busy} onclick={remove}>delete it for good</button>
		{:else}
			<button type="button" class="text-button danger" disabled={busy} onclick={() => { confirming = true; }}>delete playlist</button>
		{/if}
	</div>
</form>

<style>
	.editor { --danger: light-dark(#a3271f, #ff8f87); }
	.editor, label { display: grid; gap: 0.65rem; }
	input { width: 100%; height: 2.8rem; padding: 0.6rem; border: 1px solid var(--line); border-radius: 0.45rem; background: var(--bg); }
	ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.15rem; }
	li { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; min-height: 2.75rem; border-bottom: 1px solid var(--line); }
	li.gone .title { text-decoration: line-through; color: var(--faint); }
	.title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.buttons { display: flex; flex-wrap: wrap; gap: 0.5rem; }
	.save { background: var(--accent); color: var(--on-accent); padding-inline: 0.9rem; }
	.danger { color: var(--danger); margin-left: auto; }
</style>
