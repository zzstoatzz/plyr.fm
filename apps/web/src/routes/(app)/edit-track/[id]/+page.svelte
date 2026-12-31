<script lang="ts">
  import { onMount } from 'svelte';
  import { pathPart } from '@plyr/next-core/site-paths';
  import { page } from '$app/state';
  import { auth } from '$lib/auth';
  import EditorPanel from '$lib/catalog/EditorPanel.svelte';
  import TrackEditor from '$lib/catalog/TrackEditor.svelte';
  import Loading from '$lib/ui/Loading.svelte';
  import SignInPrompt from '$lib/ui/SignInPrompt.svelte';
  import { focusClear } from '$lib/ui/focus-clear';
  import PageTitle from '$lib/ui/PageTitle.svelte';

  let account = $state.raw(auth.getAuth());
  const opened = $derived(page.params.id ?? '');
  // the address it was opened with can be from before a change in who can listen; the editor then opens at the new one
  let moved = $state<{ opened: string; id: string }>();
  const id = $derived(moved?.opened === opened ? moved.id : opened);
  const follow = (to: string) => { moved = { opened, id: to }; };
  onMount(() => auth.subscribe(() => { account = auth.getAuth(); }));
</script>

<PageTitle name="edit track" />

<section class="page-content edit-track" use:focusClear>
  {#key id}
    {#if account.did && account.rpc}
      {#key account.rpc}
        <TrackEditor {account} {id} {opened} {follow} />
      {/key}
    {:else}
      <EditorPanel title="edit track" close={`/track/${pathPart(id)}`}>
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
