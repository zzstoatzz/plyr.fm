<script lang="ts">
  import { onMount } from 'svelte';
  import { auth } from '$lib/auth';
  import EditorPanel from '$lib/catalog/EditorPanel.svelte';
  import ProfileEditor from '$lib/catalog/ProfileEditor.svelte';
  import Loading from '$lib/ui/Loading.svelte';
  import SignInPrompt from '$lib/ui/SignInPrompt.svelte';
  import PageTitle from '$lib/ui/PageTitle.svelte';

  let account = $state.raw(auth.getAuth());
  onMount(() => auth.subscribe(() => { account = auth.getAuth(); }));
</script>

<PageTitle name="edit profile" />

<section class="page-content">
  {#if account.did && account.rpc}
    {#key account.rpc}<ProfileEditor {account} />{/key}
  {:else}
    <EditorPanel title="edit profile" close="/portal">
      {#if account.ready}
        <SignInPrompt to="edit your profile" replace />
      {:else}
        <Loading label="loading account" inline />
      {/if}
    </EditorPanel>
  {/if}
</section>
