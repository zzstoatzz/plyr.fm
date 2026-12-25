<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { resolve } from '$app/paths';
  import type { Track } from '@plyr/next-core/api';
  import { auth } from '$lib/auth';
  import { toast } from '$lib/toast.svelte';
  import { trackHref } from '$lib/tracks';
  import Icon from '$lib/ui/Icon.svelte';
  import { likes } from './likes';
  import { compactCount } from './format';

  let { track, count = true, named = false, size }: { track: Track; count?: boolean; named?: boolean; size?: number } = $props();
  let account = $state.raw(auth.getAuth());
  let snapshot = $state.raw(untrack(() => likes.snapshot(track)));
  const label = $derived((snapshot.liked ? 'Unlike' : 'Like') + (named ? ` ${track.metadata.title}` : ' track'));
  async function press() {
    await likes.toggle(track);
    const { error } = likes.snapshot(track);
    if (error) toast.error(error);
  }
  onMount(() => {
    // the dock tears its heart down a tick after the queue empties, so the track can be gone when likes reset
    const stop = likes.subscribe(() => { if (track) snapshot = likes.snapshot(track); });
    const stopAuth = auth.subscribe(() => { account = auth.getAuth(); });
    return () => { stop(); stopAuth(); };
  });
  $effect(() => { if (!track) return; account.rpc; snapshot = likes.snapshot(track); void likes.load(track); });
</script>

<span class="like-control" class:liked={snapshot.liked}>
{#if account.ready && account.rpc}
  <button class="icon-button" class:liked={snapshot.liked} type="button" aria-label={label} aria-pressed={snapshot.liked} onclick={press}><Icon name={snapshot.liked ? 'liked' : 'like'} {size} />{#if count}{compactCount(snapshot.count)}{/if}</button>
{:else}
  <a class="icon-button" href={resolve('/(app)/login') + '?' + new URLSearchParams({ return_to: trackHref(track) })} aria-label={named ? `Sign in to like ${track.metadata.title}` : 'Sign in to like'}><Icon name="like" {size} />{#if count}{compactCount(snapshot.count)}{/if}</a>
{/if}
</span>

<style>
  .like-control { position: relative; display: inline-flex; flex: none; }
  .liked { color: var(--accent); }
</style>
