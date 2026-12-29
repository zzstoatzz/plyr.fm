<script lang="ts">
  import { onMount } from 'svelte';
  import { auth } from '$lib/auth';
  import SellCard from '$lib/catalog/SellCard.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Loading from '$lib/ui/Loading.svelte';
  import SignInPrompt from '$lib/ui/SignInPrompt.svelte';
  import PageTitle from '$lib/ui/PageTitle.svelte';

  let account = $state.raw(auth.getAuth());
  onMount(() => auth.subscribe(() => { account = auth.getAuth(); }));
</script>

<PageTitle name="get paid" />

<section class="page-content get-paid">
  <header>
    <h1>get paid</h1>
    <a class="icon-button" href="/portal" aria-label="Close"><Icon name="close" /></a>
  </header>
  {#if !account.ready}
    <Loading label="loading account" inline />
  {:else if account.did}
    {#key account.did}<SellCard did={account.did} />{/key}
  {:else}
    <SignInPrompt to="choose where listeners can pay you" />
  {/if}
</section>

<style>
  .get-paid { max-width: 40rem; }
  header { display: flex; align-items: center; justify-content: space-between; gap: 1rem; margin-bottom: 0.5rem; }
</style>
