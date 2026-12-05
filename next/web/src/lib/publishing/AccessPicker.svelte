<script lang="ts">
  import { onMount } from 'svelte';
  import { waysIn } from '@plyr/next-core/access/ways-in';
  import { AUDIENCES, CHOICES, audienceOf, chosen, lastChoice, withAudience, type Audience, type Choice } from '@plyr/next-core/access/audience';
  import { formatPrice } from '@plyr/next-core/access/policy';
  import { providerName, type StoreProduct } from '@plyr/next-core/access/providers';
  import { productLine } from '@plyr/next-core/access/stores';
  import { accessProblem, buyLinkFor, downloadChoices, downloadsFor, onlyYou, previewRules, sameProduct, sellProblem, setBuying, setReceipt, setWay, wayProblem, type AccessDraft, type UploadOptions, type WayDraft } from '@plyr/next-core/publishing/upload-access';
  import WaysInList from '$lib/access/WaysInList.svelte';
  import { myStores, NO_STORES } from '$lib/access/stores';
  import Icon from '$lib/ui/Icon.svelte';
  import { resolve } from '$app/paths';

  // who can listen: everyone, people you choose (a public listing with ways in), or only you.
  // the same section in upload and edit track. the preview is the panel listeners get.
  let { access = $bindable(), options = $bindable(), artist, title, cover, disabled = false, checked = false, needsSignIn, plyrStorage = false, needsSettings, selling = true, warning, locked }: {
    access: AccessDraft; options: UploadOptions; artist: string; title: string; cover?: string; disabled?: boolean;
    /** plyr.fm storage serves the file publicly, so downloads stay on */
    plyrStorage?: boolean;
    /** a sign-in link when this session can't save buy links */
    needsSettings?: string;
    /** show each way's problem, after a submit tried */
    checked?: boolean;
    /** a sign-in link when this session can't publish the chosen kind of track */
    needsSignIn?: string;
    /** offer "where else you sell it"; edit track leaves it to the selling settings */
    selling?: boolean;
    /** what saving this choice does to people who could listen before */
    warning?: string;
    /** why who can listen can't change for this track */
    locked?: string;
  } = $props();

  const id = $props.id();
  let stores = $state.raw(NO_STORES);
  onMount(() => {
    const controller = new AbortController();
    myStores(controller.signal).then(found => { stores = found; }, () => {});
    return () => controller.abort();
  });
  const audience = $derived(audienceOf(access));
  const purchase = $derived(access.ways.find((way): way is Extract<WayDraft, { kind: 'purchase' }> => way.kind === 'purchase'));
  const members = $derived(access.ways.find((way): way is Extract<WayDraft, { kind: 'members' }> => way.kind === 'members'));
  // a ticked product the shop no longer lists still shows, so it can be unticked
  const products = $derived.by(() => {
    const listed = stores.products;
    const missing = access.ways.flatMap((way): StoreProduct[] => way.kind === 'receipt' && !listed.some(item => sameProduct(way, item))
      ? [{ provider: way.provider, storefront: way.storefront, product: way.product, title: 'a product no longer in your store', files: 0, forSale: false }] : []);
    return [...listed, ...missing];
  });
  const priceProblem = $derived(checked && purchase ? wayProblem(purchase) : undefined);
  const boughtProblem = $derived(checked && access.bought && !access.ways.some(way => way.kind === 'purchase' || way.kind === 'receipt') ? accessProblem(access) : undefined);
  const boughtWhere = $derived(access.ways.flatMap(way => {
    if (way.kind === 'purchase') return ['on plyr.fm'];
    const item = way.kind === 'receipt' ? products.find(found => sameProduct(way, found)) : undefined;
    return item ? [`on ${providerName(item.provider)} · ${productLine(item, formatPrice)}`] : [];
  }));
  const buy = $derived(buyLinkFor(options.sell));
  const preview = $derived(waysIn({ artist, rules: previewRules(access), offer: buy && { provider: 'link', subject: '', ...buy } }));
  const downloads = $derived(downloadsFor(access, options.downloads, plyrStorage));
  const sellIssue = $derived(checked ? sellProblem(options.sell) : undefined);

  function pick(value: Audience) { access = withAudience(access, value); }
  function update(way: WayDraft) { access = { ...access, ways: access.ways.map(item => item.kind === way.kind ? way : item) }; }
  function choose(choice: Choice, on: boolean) {
    access = choice === 'bought' ? setBuying(access, on) : setWay(access, choice, on);
    if (on && choice === 'members') queueMicrotask(() => document.getElementById(`${id}-members`)?.focus());
  }
  function checkout(on: boolean) {
    access = setWay(access, 'purchase', on);
    if (on) queueMicrotask(() => document.getElementById(`${id}-purchase`)?.focus());
  }
</script>

<section class="access" aria-labelledby="{id}-heading" id="who-can-listen">
  <h2 id="{id}-heading">who can listen</h2>
  <div class="layout" class:solo={audience !== 'supporters'}>
    <div class="card">
      <div class="choice" role="radiogroup" aria-label="who can listen">
        {#each AUDIENCES as item (item.value)}
          <label class="tile" class:on={audience === item.value}>
            <span class="icon"><Icon name={item.value === 'everyone' ? 'globe' : item.value === 'supporters' ? 'tag' : 'user'} size={18} /></span>
            <span class="copy"><b>{item.title}</b><small>{item.detail}</small></span>
            <input type="radio" name="{id}-audience" checked={audience === item.value} disabled={disabled || !!locked} onchange={() => pick(item.value)} />
          </label>
        {/each}
      </div>
      <p class="say">{locked ?? AUDIENCES.find(item => item.value === audience)?.say}</p>

      {#if audience === 'supporters'}
        <ul class="choices" aria-label="who can play it">
          {#each CHOICES as item (item.value)}
            {@const on = chosen(access, item.value)}
            <li>
              <label class="check" class:on>
                <input type="checkbox" checked={on} disabled={disabled || lastChoice(access, item.value)} onchange={event => choose(item.value, event.currentTarget.checked)} />
                <span class="copy"><b>{item.title}</b><small>{item.value === 'bought' && boughtWhere.length ? boughtWhere.join(', ') : item.detail}</small></span>
              </label>
              {#if on && item.value === 'bought'}
                <div class="nested" role="group" aria-label="bought where?">
                  <p class="where"><b>bought where?</b> people who buy it in any of these can play it here.</p>
                  {#each products as product (product.provider + product.product)}
                    <label class="check row" class:on={access.ways.some(way => sameProduct(way, product))}>
                      <input type="checkbox" checked={access.ways.some(way => sameProduct(way, product))} {disabled} onchange={event => { access = setReceipt(access, product, event.currentTarget.checked); }} />
                      <span class="copy"><b>{providerName(product.provider)} · {product.title}</b><small>{product.forSale ? 'for sale' : 'not for sale'}{product.files ? ` · ${product.files} ${product.files === 1 ? 'file' : 'files'}` : ''}</small></span>
                      {#if product.forSale && product.price}<span class="price">{productLine(product, formatPrice)}</span>{/if}
                    </label>
                  {/each}
                  <div class="check row" class:on={!!purchase}>
                    <input type="checkbox" id="{id}-checkout" checked={!!purchase} {disabled} onchange={event => checkout(event.currentTarget.checked)} />
                    <span class="copy">
                      <label for="{id}-checkout"><b>plyr.fm checkout</b></label>
                      {#if purchase}
                        <span class="money" class:bad={!!priceProblem}><span aria-hidden="true">$</span><input id="{id}-purchase" inputmode="decimal" autocomplete="off" placeholder="5" value={purchase.price} {disabled}
                          aria-label="price, in US dollars" aria-invalid={!!priceProblem} aria-describedby={priceProblem ? `${id}-purchase-problem` : undefined}
                          oninput={event => update({ kind: 'purchase', price: event.currentTarget.value })} /><small>USD</small></span>
                      {:else}<small>you set the price</small>{/if}
                      {#if priceProblem}<span class="problem" id="{id}-purchase-problem" role="alert">{priceProblem}</span>{/if}
                    </span>
                    <span class="soon">coming soon</span>
                  </div>
                  {#if stores.open.length && !stores.stores.length}
                    <p class="note">sell on {stores.open.map(store => providerName(store.id)).join(' or ')}? <a href={resolve('/(app)/get-paid')}>connect your store</a> to pick what you sell there.</p>
                  {:else if products.length}
                    <p class="note">prices and for-sale come from each store. change them there.</p>
                  {/if}
                  {#if boughtProblem}<p class="problem" role="alert">{boughtProblem}</p>{/if}
                </div>
              {/if}
              {#if on && item.value === 'members' && members}
                {@const problem = checked ? wayProblem(members) : undefined}
                <div class="nested">
                  <input class="people" id="{id}-members" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="handles, like name.bsky.social" value={members.people} {disabled}
                    aria-label="people you name" aria-invalid={!!problem} aria-describedby={problem ? `${id}-members-problem` : undefined}
                    oninput={event => update({ kind: 'members', people: event.currentTarget.value })} />
                  {#if problem}<p class="problem" id="{id}-members-problem" role="alert">{problem}</p>{/if}
                </div>
              {/if}
            </li>
          {/each}
        </ul>
        <p class="note">people who can listen can still record what they hear.</p>
      {/if}
      {#if warning}<p class="warning" role="status">{warning}</p>{/if}
      {#if !onlyYou(access)}
        <div class="more">
          {#if selling && options.sell}
            <div class="way">
              <span class="icon on"><Icon name="link" size={18} /></span>
              <div class="copy">
                <label for="{id}-sell"><b>where else you sell it</b></label>
                <div class="sell-row">
                  <input class="people" id="{id}-sell" type="url" inputmode="url" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="https://you.bandcamp.com/track/…" value={options.sell.url} {disabled}
                    aria-invalid={!!sellIssue} aria-describedby={sellIssue ? `${id}-sell-problem` : undefined}
                    oninput={event => { options = { ...options, sell: { ...options.sell!, url: event.currentTarget.value } }; }} />
                </div>
                <small>listeners get a buy button. a sale there doesn’t open it here.</small>
                {#if sellIssue}<p class="problem" id="{id}-sell-problem" role="alert">{sellIssue}</p>{/if}
                {#if needsSettings}<p class="problem">sign in again to save buy links. <a href={needsSettings}>sign in again</a></p>{/if}
              </div>
              <button type="button" class="remove" aria-label="remove where else you sell it" {disabled} onclick={() => { options = { ...options, sell: undefined }; }}><Icon name="x" size={18} /></button>
            </div>
          {:else if selling}
            <div class="adds"><button type="button" class="add" {disabled} onclick={() => { options = { ...options, sell: { url: '' } }; queueMicrotask(() => document.getElementById(`${id}-sell`)?.focus()); }}><Icon name="plus" size={15} />where else you sell it</button></div>
          {/if}
          <label class="switch">
            <span><b>show in feeds</b><small>{options.listed ? 'in home, latest and top tracks.' : 'off: still on your profile and in search.'}</small></span>
            <input type="checkbox" role="switch" checked={options.listed} {disabled} onchange={event => { options = { ...options, listed: event.currentTarget.checked }; }} />
          </label>
          <fieldset class="downloads" disabled={disabled || plyrStorage}>
            <legend>downloads</legend>
            {#each downloadChoices(access) as choice (choice.value)}
              <label class="pick" class:on={downloads === choice.value}>
                <input type="radio" name="{id}-downloads" checked={downloads === choice.value} onchange={() => { options = { ...options, downloads: choice.value }; }} />
                <span class="copy"><b>{choice.title}</b><small>{choice.detail}</small></span>
              </label>
            {/each}
            {#if plyrStorage}<p class="note">plyr.fm storage serves the file openly, so downloads stay on.</p>{:else if access.closed}<p class="note">a closed track’s file stays in its space, so only supporters can download it, or no one.</p>{/if}
          </fieldset>
        </div>
      {/if}
      {#if needsSignIn}<p class="problem">sign in again to allow this. what you typed stays here. <a href={needsSignIn}>sign in again</a></p>{/if}
    </div>

    {#if audience === 'supporters'}
      <div class="preview">
        <span class="cap"><Icon name="info" size={15} />what a listener without access sees</span>
        <div class="locked">
          <div class="head">
            <span class="art">{#if cover}<img src={cover} alt="" />{:else}<Icon name="music" size={20} />{/if}</span>
            <span><b>{title || 'your track'}</b><small>{artist}</small></span>
          </div>
          <WaysInList {artist} ways={preview.ways} empty preview />
        </div>
      </div>
    {/if}
  </div>
</section>

<style>
  .access { display: grid; gap: 0.25rem; scroll-margin-top: 1rem; container: access / inline-size; }
  h2 { font-size: var(--t-17-6); }
  .say { color: var(--muted); font-size: var(--t-14-4); line-height: 1.4; }
  .warning { padding: 0.7rem 0.85rem; border-radius: 0.8rem; border: 1.5px solid color-mix(in srgb, var(--accent) 50%, var(--line)); background: color-mix(in srgb, var(--accent) 8%, transparent); font-size: var(--t-14); line-height: 1.4; }
  .layout { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(0, 0.75fr); gap: 1rem; align-items: start; }
  .layout.solo { grid-template-columns: minmax(0, 1fr); }
  .card { display: grid; gap: 0.9rem; min-width: 0; padding: 1.1rem; background: var(--surface); border: 1px solid var(--line); border-radius: 0.9rem; container-type: inline-size; }
  /* the three choices sit side by side only when each has room for its words */
  .choice { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0.5rem; }
  @container (min-width: 40rem) { .choice { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
  .tile { display: flex; align-items: center; gap: 0.7rem; min-height: 3.5rem; padding: 0.7rem 0.85rem; border: 1.5px solid var(--line); border-radius: 0.8rem; cursor: pointer; }
  .tile.on { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 6%, transparent); }
  .tile:focus-within { outline: 2px solid var(--accent); outline-offset: 2px; }
  .tile input { margin-left: auto; width: 1.2rem; height: 1.2rem; accent-color: var(--accent); flex: none; }
  .copy { display: grid; gap: 0.1rem; min-width: 0; flex: 1; }
  .copy small { color: var(--faint); font-size: var(--t-13-6); line-height: 1.35; }
  .icon { width: 2.4rem; height: 2.4rem; display: grid; place-items: center; border-radius: 0.7rem; background: var(--raised); color: var(--muted); flex: none; }
  .tile.on .icon, .icon.on { background: color-mix(in srgb, var(--accent) 16%, transparent); color: var(--accent); }
  .way { display: flex; align-items: flex-start; gap: 0.75rem; padding: 0.7rem 0.5rem 0.7rem 0.8rem; border-radius: 0.8rem; background: var(--raised); }
  .way > .icon { background: color-mix(in srgb, var(--accent) 16%, transparent); }
  .remove { width: 2.75rem; height: 2.75rem; display: grid; place-items: center; flex: none; margin-top: -0.15rem; border: 0; border-radius: 50%; background: none; color: var(--faint); }
  .remove:hover { background: var(--hover); color: var(--text); }
  .money { display: inline-flex; align-items: center; gap: 0.15rem; height: 2.5rem; padding: 0 0.7rem; border: 1.5px solid var(--line); border-radius: 0.6rem; background: var(--bg); font-weight: 800; }
  .money:focus-within { border-color: var(--accent); }
  .money.bad { border-color: light-dark(#a3271f, #ff8f87); }
  .money input { width: 4.5rem; border: 0; outline: 0; background: none; color: inherit; font: inherit; font-size: max(16px, 1rem); }
  .money small { color: var(--faint); font-weight: 600; font-size: var(--t-12-8); }
  .people { width: 100%; min-width: 0; margin: 0.3rem 0 0.15rem; padding: 0.55rem 0.75rem; border: 1px solid var(--line); border-radius: 0.6rem; background: var(--bg); color: inherit; font-size: max(16px, 1rem); }
  .people:focus { outline: 2px solid var(--accent); outline-offset: 1px; }
  .soon { display: inline-flex; align-items: center; height: 1.25rem; padding: 0 0.45rem; margin-left: 0.2rem; border-radius: 999px; background: var(--hover); color: var(--faint); font-size: var(--t-11-2); font-weight: 800; white-space: nowrap; }
  .choices { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.45rem; }
  .check { display: flex; align-items: center; gap: 0.75rem; min-height: 3.25rem; padding: 0.6rem 0.8rem; border: 1.5px solid var(--line); border-radius: 0.8rem; cursor: pointer; }
  .check.on { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 6%, transparent); }
  .check:focus-within { outline: 2px solid var(--accent); outline-offset: 2px; }
  .check input[type='checkbox'] { width: 1.2rem; height: 1.2rem; margin: 0; flex: none; accent-color: var(--accent); }
  .check.row { background: var(--bg); }
  .check.row.on { background: color-mix(in srgb, var(--accent) 6%, var(--bg)); }
  .nested { display: grid; gap: 0.45rem; margin: 0.45rem 0 0.2rem 1.6rem; }
  .where { color: var(--muted); font-size: var(--t-13-6); line-height: 1.4; }
  .where b { color: var(--text); }
  .price { font-weight: 800; white-space: nowrap; }
  .note a { color: var(--accent); text-decoration: underline; }
  .adds { display: flex; flex-wrap: wrap; gap: 0.45rem; }
  .add { display: inline-flex; align-items: center; gap: 0.35rem; min-height: 2.75rem; padding: 0 0.9rem; border-radius: 999px; border: 1.5px dashed var(--line); background: none; color: var(--muted); font-size: var(--t-14); font-weight: 700; }
  .add:hover { border-color: var(--accent); color: var(--text); }
  .note { color: var(--faint); font-size: var(--t-13-6); line-height: 1.4; }
  .problem { color: light-dark(#a3271f, #ff8f87); font-size: var(--t-13-6); margin-top: 0.2rem; }
  .problem a { color: inherit; text-decoration: underline; }
  .more { display: grid; gap: 0.9rem; min-width: 0; padding-top: 0.9rem; border-top: 1px solid var(--line); }
  .sell-row { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; min-width: 0; margin: 0.3rem 0 0.15rem; }
  .sell-row .people { flex: 1 1 10rem; width: auto; min-width: 0; margin: 0; }
  .switch { display: flex; align-items: center; justify-content: space-between; gap: 1rem; cursor: pointer; }
  .switch span { display: grid; gap: 0.15rem; }
  .switch small { color: var(--faint); font-size: var(--t-13-6); line-height: 1.35; }
  .switch input { appearance: none; flex: none; position: relative; width: 2.6rem; height: 1.5rem; margin: 0; border-radius: 999px; background: var(--hover); cursor: pointer; transition: background 0.15s; }
  .switch input::after { content: ''; position: absolute; left: 0.2rem; top: 0.2rem; width: 1.1rem; height: 1.1rem; border-radius: 50%; background: var(--faint); transition: transform 0.15s; }
  .switch input:checked { background: var(--accent); }
  .switch input:checked::after { transform: translateX(1.1rem); background: var(--on-accent); }
  .switch input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .downloads { display: grid; gap: 0.4rem; margin: 0; padding: 0; border: 0; min-width: 0; }
  .downloads legend { padding: 0; margin-bottom: 0.4rem; font-size: var(--t-12-8); font-weight: 700; color: var(--faint); letter-spacing: 0.04em; }
  .downloads:disabled .pick { opacity: 0.6; cursor: default; }
  .pick { display: flex; align-items: center; gap: 0.7rem; min-height: 2.75rem; padding: 0.55rem 0.75rem; border: 1.5px solid var(--line); border-radius: 0.7rem; cursor: pointer; }
  .pick.on { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 6%, transparent); }
  .pick:focus-within { outline: 2px solid var(--accent); outline-offset: 2px; }
  .pick input { width: 1.1rem; height: 1.1rem; margin: 0; accent-color: var(--accent); flex: none; }
  .preview { display: grid; gap: 0.55rem; }
  .cap { display: flex; align-items: center; gap: 0.4rem; font-size: var(--t-12); font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase; color: var(--faint); }
  .locked { display: grid; gap: 0.6rem; padding: 1rem; border-radius: 0.9rem; background: var(--surface); border: 1px solid var(--line); }
  .head { display: flex; align-items: center; gap: 0.7rem; }
  .head b { display: block; overflow-wrap: anywhere; }
  .head small { color: var(--faint); font-size: var(--t-12-8); }
  .art { width: 3rem; height: 3rem; flex: none; display: grid; place-items: center; overflow: hidden; border-radius: 0.45rem; background: var(--raised); color: var(--faint); }
  .art img { width: 100%; height: 100%; object-fit: cover; }
  /* the section sits in full pages and narrow panels alike, so it follows its own width */
  @container access (max-width: 44rem) {
    .layout { grid-template-columns: minmax(0, 1fr); }
    .tile { padding: 0.65rem 0.7rem; }
  }
</style>
