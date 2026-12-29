<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { auth } from '$lib/auth';
  import EditorPanel from '$lib/catalog/EditorPanel.svelte';
  import TrackEditor from '$lib/catalog/TrackEditor.svelte';
  import PrivateTrackEditor from '$lib/catalog/PrivateTrackEditor.svelte';
  import { ownerTrackAddress } from '@plyr/next-core/track-access';
  import Loading from '$lib/ui/Loading.svelte';
  import SignInPrompt from '$lib/ui/SignInPrompt.svelte';
  import { focusClear } from '$lib/ui/focus-clear';

  let account = $state.raw(auth.getAuth());
  const opened = $derived(page.params.id ?? '');
  // the address it was opened with can be from before a change in who can listen; the editor then opens at the new one
  let moved = $state<{ opened: string; id: string }>();
  const id = $derived(moved?.opened === opened ? moved.id : opened);
  const follow = (to: string) => { moved = { opened, id: to }; };
  const address = $derived(ownerTrackAddress(id));
  onMount(() => auth.subscribe(() => { account = auth.getAuth(); }));
</script>

<svelte:head><title>edit track · plyr.fm</title></svelte:head>

<section class="page-content edit-track" use:focusClear>
  {#key id}
    {#if account.did && account.rpc}
      {#key account.rpc}
        {#if address && address.owner === account.did}<PrivateTrackEditor {account} rkey={address.rkey} {opened} {follow} />
        {:else}<TrackEditor {account} {id} {opened} {follow} />{/if}
      {/key}
    {:else}
      <EditorPanel title="edit track" close={`/track/${encodeURIComponent(id)}`}>
        {#if account.ready}
          <SignInPrompt to="edit your track" replace />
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
