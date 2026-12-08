<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { page } from '$app/state';
	import { shortDate } from '@plyr/next-core/dates';
	import { ModerationError, type AgentKey } from '@plyr/next-core/moderation';
	import type { Agent } from '@plyr/next-core/auth-state';
	import { addGrants, grantFailure } from '$lib/auth';
	import { authConfig } from '$lib/auth-config';
	import { moderation } from '$lib/moderation/client';
	import { toast } from '$lib/toast.svelte';
	import Loading from '$lib/ui/Loading.svelte';

	let { agent }: { agent: Agent } = $props();

	const SERVER = 'https://plyr-next-moderation-mcp.fly.dev/mcp';
	let keys = $state<AgentKey[] | null>(null);
	let error = $state('');
	let needsGrant = $state(false);
	let granting = $state(false);
	let name = $state('');
	let making = $state(false);
	let made = $state<{ name: string; key: string } | null>(null);
	let removing = $state<number | null>(null);
	let request: AbortController | undefined;
	const command = $derived(made ? `claude mcp add --transport http plyr-moderation ${SERVER} --header "Authorization: Bearer ${made.key}"` : '');

	async function load() {
		request?.abort();
		const controller = request = new AbortController();
		error = '';
		try { keys = await moderation(agent).agentKeys(controller.signal); }
		catch (failure) {
			if (controller.signal.aborted) return;
			needsGrant = failure instanceof ModerationError && failure.code === 'GrantRequired';
			error = needsGrant ? '' : failure instanceof Error ? failure.message : "couldn't load your keys.";
		}
	}
	async function allow() {
		granting = true;
		try { await addGrants(authConfig.MODERATOR_SCOPE_PARTS, `/moderation${page.url.search}`); }
		catch (failure) { console.warn('agent key grant did not start', failure); error = grantFailure(failure) ?? ''; granting = false; }
	}
	async function make(event: SubmitEvent) {
		event.preventDefault();
		if (!name.trim() || making) return;
		making = true;
		error = '';
		try {
			made = await moderation(agent).makeAgentKey(name);
			name = '';
			await load();
		} catch (failure) { error = failure instanceof Error ? failure.message : "couldn't make that key."; }
		finally { making = false; }
	}
	async function remove(key: AgentKey) {
		removing = key.id;
		error = '';
		try {
			await moderation(agent).revokeAgentKey(key.id);
			keys = keys?.filter(each => each.id !== key.id) ?? null;
			if (made?.name === key.name) made = null;
			toast.add(`${key.name} can't decide anything now`, 'success');
		} catch (failure) { error = failure instanceof Error ? failure.message : "couldn't remove that key."; }
		finally { removing = null; }
	}
	async function copy(text: string, what: string) {
		try { await navigator.clipboard.writeText(text); toast.add(`${what} copied`, 'success'); }
		catch { toast.add(`couldn't copy the ${what}.`, 'error'); }
	}
	onMount(() => { void load(); });
	onDestroy(() => request?.abort());
</script>

<section class="agents" aria-labelledby="agents-heading">
	<h2 id="agents-heading">agents</h2>
	<p class="lede">give an agent a key and it can read the queue and decide the same things you can, as you. every decision it makes says which key made it, and you can undo any of them. remove a key and it stops working right away.</p>

	{#if needsGrant}
		<div class="grant">
			<p>to manage agent keys, let plyr.fm ask your account for one more permission. you'll come right back here.</p>
			<button class="hero-pill primary" type="button" disabled={granting} onclick={allow}>{granting ? 'opening…' : 'allow agent keys'}</button>
		</div>
	{:else if !keys && !error}
		<Loading label="loading your keys" inline />
	{:else if keys}
		{#if made}
			<div class="made" role="status">
				<strong>copy the key for {made.name} now. plyr.fm won't show it again.</strong>
				<div class="line"><code>{made.key}</code><button class="text-button" type="button" onclick={() => copy(made!.key, 'key')}>copy</button></div>
				<span class="k">to connect Claude Code, run:</span>
				<div class="line"><code>{command}</code><button class="text-button" type="button" onclick={() => copy(command, 'command')}>copy</button></div>
				<button class="text-button done" type="button" onclick={() => (made = null)}>i saved it</button>
			</div>
		{/if}
		{#if keys.length}
			<ul>
				{#each keys as key (key.id)}
					<li>
						<span class="what"><strong class="truncate">{key.name}</strong><small>made {shortDate(key.createdAt)} · {key.lastUsedAt ? `last used ${shortDate(key.lastUsedAt)}` : 'not used yet'}</small></span>
						<button class="text-button" type="button" disabled={removing === key.id} onclick={() => remove(key)}>{removing === key.id ? 'removing…' : 'remove'}</button>
					</li>
				{/each}
			</ul>
		{:else}
			<p class="none">no agents have a key yet.</p>
		{/if}
		<form onsubmit={make}>
			<label>name it after the agent<input type="text" bind:value={name} maxlength="64" placeholder="claude code" autocomplete="off" /></label>
			<button class="hero-pill primary" type="submit" disabled={making || !name.trim()}>{making ? 'making…' : 'make a key'}</button>
		</form>
	{/if}
	{#if error}<p class="error" role="alert">{error} {#if !keys}<button class="text-button" type="button" onclick={load}>try again</button>{/if}</p>{/if}
</section>

<style>
	.agents { display: flex; flex-direction: column; gap: 0.75rem; max-width: 44rem; }
	h2 { font-size: 1.25rem; }
	.lede, .grant p { color: var(--muted); }
	.grant { display: flex; flex-direction: column; align-items: start; gap: 0.5rem; }
	ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.45rem; }
	li { display: flex; align-items: center; gap: 0.75rem; justify-content: space-between; min-height: 3.25rem; padding: 0.6rem 0.85rem; border: 1px solid var(--line); border-radius: 0.9rem; background: var(--surface); }
	.what { display: flex; flex-direction: column; min-width: 0; }
	small, .k { color: var(--faint); font-size: var(--t-13-6); }
	.none { color: var(--faint); font-style: italic; }
	.made { display: flex; flex-direction: column; gap: 0.4rem; padding: 0.85rem 0.95rem; border: 1px solid var(--accent); border-radius: 0.9rem; background: var(--raised); }
	.line { display: flex; gap: 0.6rem; align-items: start; }
	code { flex: 1; min-width: 0; overflow-wrap: anywhere; font-size: var(--t-13-6); padding: 0.45rem 0.6rem; border-radius: 0.5rem; background: var(--bg); }
	.done { align-self: start; color: var(--accent); }
	form { display: flex; gap: 0.6rem; align-items: end; flex-wrap: wrap; }
	label { display: flex; flex-direction: column; gap: 0.3rem; flex: 1; min-width: 12rem; font-size: var(--t-13-6); color: var(--muted); }
	input { font: inherit; font-size: 16px; padding: 0.55rem 0.7rem; min-height: 2.75rem; border: 1px solid var(--line); border-radius: 0.65rem; background: var(--bg); color: var(--text); }
	.error { color: light-dark(#b42318, #ff8a80); font-size: var(--t-13-6); }
</style>
