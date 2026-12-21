<script lang="ts">
  import { sayFailure } from '@plyr/next-core/plain-error';
  import { onMount, tick } from 'svelte';
  import { formatPrice } from '@plyr/next-core/access/policy';
  import { memberDid } from '@plyr/next-core/access/policy-read';
  import { openProviders, type ReceiptProvider, type StoreProduct } from '@plyr/next-core/access/providers';
  import { productLine, productNote, publicRecords, shopHandle, withoutStore, withStore, type Store } from '@plyr/next-core/access/stores';
  import type { SellingSettings } from '@plyr/next-core/selling';
  import { api } from '$lib/api';
  import Sheet from '$lib/ui/Sheet.svelte';

  // stores the artist sells through, connected once so their products can be
  // picked under "people who bought it". only stores whose receipts would count
  // for this artist are offered; there are none until plyr.fm checks a store.
  let { did, handle, settings, busy, save }: {
    did: string; handle?: string; settings: SellingSettings; busy: boolean;
    save: (patch: Partial<SellingSettings>, done: string) => Promise<boolean>;
  } = $props();

  let open = $state.raw<ReceiptProvider[]>([]);
  let names = $state.raw<Record<string, string>>({});
  let sheet: Sheet;
  let connecting = $state.raw<ReceiptProvider>();
  let address = $state('');
  let storefrontAddress = $state('');
  let found = $state.raw<{ shop: string; storefront?: string; products: StoreProduct[] }>();
  let looking = $state(false);
  let problem = $state('');
  let input = $state<HTMLInputElement>();
  let controller: AbortController | undefined;

  const connected = (provider: string) => settings.stores.find(store => store.provider === provider);

  onMount(() => {
    controller = new AbortController();
    api.artist(did, controller.signal).then(artist => { open = openProviders(artist.store_providers); }, () => {});
    return () => controller?.abort();
  });

  $effect(() => {
    for (const store of settings.stores) {
      if (names[store.shop]) continue;
      void shopHandle(store.shop).then(name => { names = { ...names, [store.shop]: name }; });
    }
  });

  async function connect(provider: ReceiptProvider) {
    connecting = provider;
    const current = connected(provider.id);
    address = current ? names[current.shop] ?? current.shop : handle ?? '';
    storefrontAddress = current?.storefront?.replace(/^did:web:/, '') ?? '';
    found = undefined; problem = '';
    sheet.show();
    await tick();
    input?.focus();
  }

  async function look(event: SubmitEvent) {
    event.preventDefault();
    if (!connecting) return;
    problem = ''; found = undefined; looking = true;
    try {
      const storefront = connecting.storefront ? connecting.storefront.did(storefrontAddress) : undefined;
      if (connecting.storefront && !storefront) { problem = `that isn't a web address. it looks like ${connecting.storefront.placeholder}.`; return; }
      const shop = await memberDid(address);
      const products = await connecting.products(shop, publicRecords(controller?.signal), storefront);
      if (!products.length) problem = `nothing is for sale on ${connecting.name} from ${address.trim().replace(/^@/, '')} yet.`;
      else found = { shop, storefront, products };
    } catch (failure) {
      problem = sayFailure(failure, 'could not read that shop.');
    } finally { looking = false; }
  }

  async function confirm() {
    if (!connecting || !found) return;
    const store: Store = { provider: connecting.id, shop: found.shop, ...(found.storefront ? { storefront: found.storefront } : {}) };
    if (await save({ stores: withStore(settings.stores, store) }, `${connecting.name} connected`)) sheet.close();
  }

  async function disconnect(provider: ReceiptProvider) {
    await save({ stores: withoutStore(settings.stores, provider.id) }, `${provider.name} disconnected. tracks it opens stay as they are.`);
  }
</script>

{#if open.length}
  <div class="card">
    <b>stores</b><small>connect a store you sell through. people who buy there can play it here.</small>
    <ul>
      {#each open as provider (provider.id)}
        {@const store = connected(provider.id)}
        <li>
          <span class="names"><span class="title">{provider.name}</span><small>{store ? `connected: ${names[store.shop] ?? 'your shop'}` : 'not connected'}</small></span>
          {#if store}
            <button type="button" class="pill" disabled={busy} onclick={() => connect(provider)}>change</button>
            <button type="button" class="pill" disabled={busy} onclick={() => disconnect(provider)}>disconnect</button>
          {:else}
            <button type="button" class="pill add" disabled={busy} onclick={() => connect(provider)}>connect</button>
          {/if}
        </li>
      {/each}
    </ul>
    {#if settings.stores.length}<p class="hint">pick what they bought (an album or the track alone) under "people who bought it" when you choose who can listen.</p>{/if}
  </div>
{/if}

<Sheet bind:this={sheet} title={connecting ? `connect ${connecting.name}` : 'connect a store'} busy={busy || looking}>
  <form class="connect" novalidate onsubmit={look}>
    <label><small>the account your shop sells from</small>
      <span class="line">
        <input bind:this={input} autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="you.bsky.social" bind:value={address} aria-invalid={!!problem} aria-describedby={problem ? 'shop-problem' : undefined} oninput={() => { found = undefined; }} />
        {#if !connecting?.storefront}{@render find()}{/if}
      </span>
    </label>
    {#if connecting?.storefront}
      <label><small>{connecting.storefront.ask}</small>
        <span class="line">
          <input autocomplete="off" autocapitalize="none" spellcheck="false" inputmode="url" placeholder={connecting.storefront.placeholder} bind:value={storefrontAddress} aria-invalid={!!problem} aria-describedby={problem ? 'shop-problem' : undefined} oninput={() => { found = undefined; }} />
          {@render find()}
        </span>
      </label>
    {/if}
    {#snippet find()}
      <button class="text-button strong" type="submit" disabled={looking || !address.trim() || (!!connecting?.storefront && !storefrontAddress.trim())}>{looking ? 'looking…' : 'find'}</button>
    {/snippet}
    {#if problem}<p id="shop-problem" class="error" role="alert">{problem}</p>{/if}
    {#if found}
      <p class="hint">for sale in your shop</p>
      <ul class="products">
        {#each found.products as product (product.good)}
          <li><span class="names"><span class="title">{product.title}</span>{#if productNote(product)}<small>{productNote(product)}</small>{/if}</span><span class="price">{productLine(product, formatPrice)}</span></li>
        {/each}
      </ul>
      <p class="hint">connecting changes nothing for listeners. it makes these choosable under who can listen.</p>
      <button class="text-button strong" type="button" disabled={busy} onclick={confirm}>connect</button>
    {/if}
  </form>
</Sheet>

<style>
  .card { display: grid; gap: 0.35rem; border: 1px solid var(--line); border-radius: 0.9rem; background: var(--surface); padding: 1rem; }
  small, .hint { color: var(--faint); font-size: var(--t-12-8); }
  ul { list-style: none; padding: 0; margin: 0.4rem 0 0; }
  li { display: flex; align-items: center; gap: 0.5rem; min-height: 3.25rem; border-top: 1px solid var(--line); }
  .names { flex: 1; min-width: 0; display: grid; }
  .title { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .price { font-weight: 800; white-space: nowrap; }
  .pill { min-height: 2.75rem; padding: 0 1rem; border-radius: 999px; border: 1px solid var(--line); background: none; color: var(--muted); font-size: var(--t-14-4); white-space: nowrap; }
  .pill.add { border-color: var(--accent); color: var(--accent); font-weight: 650; }
  .connect { display: grid; gap: 0.6rem; padding: 0 1rem 0.5rem; }
  label { display: grid; gap: 0.3rem; }
  .line { display: flex; gap: 0.5rem; }
  input { flex: 1; min-height: 2.75rem; min-width: 0; padding-inline: 0.7rem; border-radius: 0.6rem; border: 1px solid var(--line); background: var(--bg); color: var(--text); font-size: max(16px, 1rem); }
  .products { max-height: min(20rem, 45dvh); overflow-y: auto; margin: 0; }
  .error { color: var(--danger, var(--text)); font-size: var(--t-13-6); }
  .connect > .text-button { justify-self: start; }
</style>
