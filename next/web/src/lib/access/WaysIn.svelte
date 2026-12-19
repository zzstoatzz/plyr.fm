<script lang="ts">
  import { page } from '$app/state';
  import { resolve } from '$app/paths';
  import type { Track } from '@plyr/next-core/api';
  import { implicitRule, trackSpace, type Policy } from '@plyr/next-core/access/policy';
  import { listPolicies } from '@plyr/next-core/access/policy-read';
  import { waysIn, yoursLine } from '@plyr/next-core/access/ways-in';
  import type { Offer } from '@plyr/next-core/selling';
  import { auth } from '$lib/auth';
  import { authConfig } from '$lib/auth-config';
  import { artistName } from '$lib/tracks';
  import WaysInList from './WaysInList.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { warmTrack } from '$lib/media/gated-warm';

  // a closed track, seen by someone other than its artist: who can listen and how to get in
  // `admitted`: the rules already let this listener in, so there's nothing to show
  let { track, offer, support, admitted = $bindable(false) }: { track: Track; offer?: Offer; support?: string; admitted?: boolean } = $props();
  const space = $derived(trackSpace(track, authConfig.AUDIO_SPACE_TYPE));
  let policies = $state.raw<Policy[]>();
  // signing in, switching accounts or a session restoring after mount changes who's looking
  let viewer = $state(auth.getAuth().did ?? undefined);
  $effect(() => auth.subscribe(() => { viewer = auth.getAuth().did ?? undefined; }));
  $effect(() => {
    const current = space;
    if (!current) return;
    const controller = new AbortController();
    listPolicies({ policyCollection: authConfig.NSID.policy, audioSpaceType: authConfig.AUDIO_SPACE_TYPE }, track.artist.did, current, controller.signal)
      .then(found => { policies = found; }, () => { if (!controller.signal.aborted) policies = []; });
    return () => controller.abort();
  });
  const rules = $derived(policies?.length ? policies : (() => { const rule = space ? implicitRule(space) : undefined; return rule ? [{ rule }] : []; })());
  const result = $derived(waysIn({ artist: artistName(track), rules, offer, support, viewer }));
  // the artist's PDS answers for this listener (it checks the receipt with plyr.fm): a granted credential means
  // they're in, and the same answer readies the press. undefined while it asks, so a buyer never sees the buy card
  let granted = $state<boolean | null | undefined>(undefined);
  $effect(() => {
    const asked = track;
    if (!viewer) { granted = null; return; }
    granted = undefined;
    let current = true;
    void warmTrack(asked).then(answer => { if (current) granted = answer; });
    return () => { current = false; };
  });
  const yours = $derived(granted === true ? yoursLine(rules) : undefined);
  $effect(() => { admitted = result.admitted || granted === true; });
  const signIn = $derived(`${resolve('/(app)/login')}?${new URLSearchParams({ return_to: page.url.pathname + page.url.search })}`);
</script>

{#if space && !result.admitted && granted === true}
  {#if yours}<p class="yours"><Icon name="check" size={16} /> {yours}</p>{/if}
{:else if space && !result.admitted && granted !== undefined}
  <WaysInList artist={artistName(track)} ways={result.ways} note={result.note} empty={!!policies} {signIn} />
{/if}

<style>
  .yours { display: flex; align-items: center; justify-content: center; gap: 0.4rem; margin-top: 0.5rem; color: var(--muted); font-size: var(--t-14-4); }
</style>
