<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { resolve } from '$app/paths';
  import type { Track } from '@plyr/next-core/api';
  import { MAX_COMMENT_BYTES } from '@plyr/next-core/track-comments';
  import { auth } from '$lib/auth';
  import { player } from '$lib/player.svelte';
  import { clock, trackHref } from '$lib/tracks';
  import Icon from '$lib/ui/Icon.svelte';
  import { toast } from '$lib/toast.svelte';
  import { comments } from './comments';

  let { track }: { track: Track } = $props();
  let account = $state.raw(auth.getAuth());
  let enabled = $state(false);
  let writing = $state.raw(comments.draft(untrack(() => track.id)));
  let busy = $state(false);
  let error = $state('');
  let live = false;
  const id = $props.id();
  const position = $derived(!player.liveStation && player.current?.id === track.id ? player.position : 0);
  const draft = $derived(writing.text);
  const seconds = $derived(writing.at === undefined ? position : writing.at / 1000);
  const tooLong = $derived(new TextEncoder().encode(draft.trim()).length > MAX_COMMENT_BYTES);
  const signIn = $derived(resolve('/(app)/login') + '?' + new URLSearchParams({ return_to: trackHref(track) }));
  onMount(() => {
    live = true;
    const stop = auth.subscribe(() => {
      const next = auth.getAuth();
      if (next.rpc !== account.rpc) { busy = false; error = ''; writing = comments.draft(track.id); }
      account = next;
    });
    return () => { live = false; stop(); };
  });
  // Only artists who turned comments on get a composer.
  $effect(() => {
    const id = track.id;
    const update = () => { enabled = comments.snapshot(id).enabled; writing = comments.draft(id); };
    const unsubscribe = comments.subscribe(id, update);
    update();
    if (!comments.hasLoaded(id)) comments.loadComments(id);
    return unsubscribe;
  });
  // Grow with the text instead of showing a resize grip.
  function grow(field: HTMLTextAreaElement) {
    const fit = () => { field.style.height = 'auto'; field.style.height = `${field.scrollHeight + field.offsetHeight - field.clientHeight}px`; };
    $effect(() => { draft; fit(); });
  }
  async function post() {
    if (!account.commenting || !draft.trim() || busy || tooLong) return;
    const session = account.rpc;
    const target = track;
    const current = () => live && auth.getAuth().rpc === session && track.record.uri === target.record.uri;
    error = '';
    busy = true;
    try {
      await comments.addComment(target, draft.trim(), seconds * 1000);
    } catch {
      if (current()) error = 'could not post your comment. try again.';
      else if (auth.getAuth().rpc === session) toast.add(`could not post your comment. it’s kept on ${target.metadata.title}.`, 'error');
    }
    finally { if (current()) busy = false; }
  }
</script>

{#if enabled && account.commenting && track.record.cid}
  <form onsubmit={event => { event.preventDefault(); void post(); }}>
    <label for={id} class="sr-only">add a comment</label>
    <textarea {@attach grow} {id} rows={1} placeholder={`comment at ${clock(seconds)}`} maxlength={MAX_COMMENT_BYTES} value={draft} disabled={busy}
      onkeydown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); void post(); } }}
      oninput={event => { const text = event.currentTarget.value; comments.setDraft(track.id, { text, at: text.trim() ? writing.at ?? position * 1000 : undefined }); error = ''; }}></textarea>
    <!-- the placeholder names the moment while empty; once there is a draft the chip holds it, tap to move it to now -->
    {#if draft.trim()}<button type="button" class="chip" aria-label={`Comment at ${clock(seconds)}, move to now`} onclick={() => comments.setDraft(track.id, { text: draft, at: position * 1000 })}>at {clock(seconds)}</button>{/if}
    <button type="submit" class="send" aria-label="Post comment" disabled={busy || !draft.trim() || tooLong}><Icon name={busy ? 'clock' : 'arrow_up'} size={16} /></button>
  </form>
{:else if enabled && track.record.cid}
  <a class="sign-in" href={signIn}>{account.did ? 'reconnect' : 'sign in'} to comment</a>
{/if}
{#if error || tooLong}<p role="alert" class="state">{tooLong ? 'that comment is too long.' : error}</p>{/if}

<style>
  form, .sign-in { display: flex; align-items: center; gap: 0.5rem; min-height: 2.75rem; border: 1px solid var(--line); border-radius: 1.375rem; background: var(--bg); }
  form { padding: 0 0.3rem 0 0.875rem; }
  form:focus-within { border-color: var(--accent); }
  textarea { flex: 1; min-width: 0; min-height: 2.5rem; max-height: 8rem; padding: 0.5rem 0; border: 0; resize: none; overflow-y: auto; background: transparent; color: var(--text); }
  textarea:focus-visible { outline: none; }
  textarea::placeholder { color: var(--faint); }
  .chip { flex: none; min-height: 1.875rem; padding: 0 0.625rem; border: 0; border-radius: 1rem; background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--accent); font-size: var(--t-13-6); font-weight: 600; font-variant-numeric: tabular-nums; cursor: pointer; }
  .send { flex: none; display: grid; place-items: center; width: 2.125rem; height: 2.125rem; padding: 0; border: 0; border-radius: 50%; background: var(--accent); color: var(--on-accent); cursor: pointer; }
  .send:disabled { background: var(--raised); color: var(--faint); cursor: default; }
  .sign-in { padding: 0 1rem; color: var(--muted); font-size: var(--t-14); }
  .sign-in:hover { color: var(--text); }
  .state { color: var(--danger); font-size: var(--t-13-6); padding: 0.35rem 0.75rem 0; }
  .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
</style>
