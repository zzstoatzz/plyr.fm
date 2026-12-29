<script lang="ts">
  import { onMount } from 'svelte';
  import { auth } from '$lib/auth';
  import CreatorPortal from '$lib/catalog/CreatorPortal.svelte';
  import Loading from '$lib/ui/Loading.svelte';
  import SignInPrompt from '$lib/ui/SignInPrompt.svelte';
  import PageTitle from '$lib/ui/PageTitle.svelte';

  let account = $state.raw(auth.getAuth());
  onMount(() => auth.subscribe(() => { account = auth.getAuth(); }));
</script>

<PageTitle name="you" />

<section class="page-content">
  {#if !account.ready}
    <Loading label="loading account" inline />
  {:else if account.did && account.rpc}
    {#key account.rpc}<CreatorPortal account={{ ...account, did: account.did, rpc: account.rpc }} />{/key}
  {:else}
    <h1>your uploads</h1>
    <SignInPrompt to="manage your uploads" />
  {/if}
</section>
