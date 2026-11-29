<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { auth } from '$lib/auth';
  import EditorPanel from '$lib/catalog/EditorPanel.svelte';
  import TrackEditor from '$lib/catalog/TrackEditor.svelte';
  import PrivateTrackEditor from '$lib/catalog/PrivateTrackEditor.svelte';
  import { ownerTrackAddress } from '@plyr/next-core/track-access';
  import Loading from '$lib/ui/Loading.svelte';
  import { focusClear } from '$lib/ui/focus-clear';

  let account = $state.raw(auth.getAuth());
  const id = $derived(page.params.id ?? '');
  const address = $derived(ownerTrackAddress(id));
  const returnTo = $derived(page.url.searchParams.get('return_to') === '/portal' ? '/portal' : undefined);
  onMount(() => auth.subscribe(() => { account = auth.getAuth(); }));
</script>

<svelte:head><title>edit track · plyr.fm</title></svelte:head>

<section class="page-content edit-track" use:focusClear>
  {#key id}
    {#if account.did && account.rpc}
      {#key account.rpc}
        {#if address && address.owner === account.did}<PrivateTrackEditor {account} rkey={address.rkey} {returnTo} />
        {:else}<TrackEditor {account} {id} {returnTo} />{/if}
      {/key}
    {:else}
      <EditorPanel title="edit track" close={returnTo ?? `/track/${encodeURIComponent(id)}`}>
        {#if account.ready}
          <p class="state">sign in to edit your track.</p>
          <a class="text-button" href={'/login?' + new URLSearchParams({ return_to: page.url.pathname + page.url.search })} data-sveltekit-replacestate>sign in</a>
        {:else}
          <Loading label="loading account" inline />
        {/if}
      </EditorPanel>
    {/if}
  {/key}
</section>

<style>
  .edit-track { --glass: light-dark(rgb(255 255 255 / 0.72), rgb(20 20 20 / 0.66)); }
  :global(.frame.hasPlayer) .edit-track { --bar-offset: var(--dock); }
  @media (max-width: 720px) {
    .edit-track { --bar-offset: var(--tabs); }
    :global(.frame.hasPlayer) .edit-track { --bar-offset: calc(var(--tabs) + var(--dock)); }
  }
</style>
