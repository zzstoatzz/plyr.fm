<script lang="ts">
  import type { Track } from '@plyr/next-core/api';
  import { implicitRule, isOpen, trackSpace, type Policy } from '@plyr/next-core/access/policy';
  import { listPolicies } from '@plyr/next-core/access/policy-read';
  import { accessLine } from '@plyr/next-core/access/summary';
  import { isPrivateTrack } from '@plyr/next-core/track-access';
  import { auth } from '$lib/auth';
  import { authConfig } from '$lib/auth-config';

  // one line for the artist on who can listen to their closed track, like iOS now playing; nothing for anyone else
  let { track }: { track: Track } = $props();
  let viewer = $state(auth.getAuth().did ?? undefined);
  $effect(() => auth.subscribe(() => { viewer = auth.getAuth().did ?? undefined; }));
  const mine = $derived(!!viewer && viewer === track.artist.did);
  const space = $derived(trackSpace(track, authConfig.AUDIO_SPACE_TYPE));
  let read = $state.raw<{ space: string; policies?: Policy[]; error?: string }>();
  $effect(() => {
    const current = space;
    if (!current || !mine) return;
    const controller = new AbortController();
    listPolicies({ policyCollection: authConfig.NSID.policy, audioSpaceType: authConfig.AUDIO_SPACE_TYPE }, track.artist.did, current, controller.signal)
      .then(policies => { read = { space: current, policies }; }, () => { if (!controller.signal.aborted) read = { space: current, error: 'could not read who can listen.' }; });
    return () => controller.abort();
  });
  const line = $derived.by(() => {
    if (isPrivateTrack(track) && !space) return accessLine({ state: 'owner-only' }, mine);
    if (isOpen(track)) return undefined;
    if (!space) return accessLine({ state: 'closed' }, mine);
    const current = read?.space === space ? read : undefined;
    return accessLine({ state: 'closed', space, policies: current?.policies, error: current?.error, fallback: implicitRule(space) }, mine);
  });
</script>

{#if line}<p class="access" data-testid="now-playing-access">{line}</p>{/if}

<style>
  .access { margin: 0.75rem 0 0; color: var(--muted); font-size: var(--t-14-4); }
</style>
