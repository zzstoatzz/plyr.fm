<script lang="ts">
  import { onMount } from 'svelte';
  import { CHOICES, audienceOf, chosen, lastChoice, withAudience, type Audience, type Choice } from '@plyr/next-core/access/audience';
  import { formatPrice } from '@plyr/next-core/access/policy';
  import { formatProvider, providerName, type StoreProduct } from '@plyr/next-core/access/providers';
  import { productLine, productsFor, singleInstead, singleInsteadLine, titleKey, type MyStores } from '@plyr/next-core/access/stores';
  import { accessProblem, downloadChoices, downloadsFor, onlyYou, sameProduct, sellProblem, setBuying, setReceipt, setWay, wayProblem, type AccessDraft, type UploadOptions, type WayDraft } from '@plyr/next-core/publishing/upload-access';
  import { myStores, NO_STORES } from '$lib/access/stores';
  import Icon, { type IconName } from '$lib/ui/Icon.svelte';
  import { resolve } from '$app/paths';

  // who can listen, one list: everyone or only you on their own, or any mix of the people between them.
  // the same section in upload, album upload and edit track.
  let { access = $bindable(), options = $bindable(), title, disabled = false, checked = false, needsSignIn, plyrStorage = false, needsSettings, selling = true, warning, locked, album, shared = !!album, stores = $bindable(NO_STORES) }: {
    access: AccessDraft; options: UploadOptions; title: string; disabled?: boolean;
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
    /** its tracks' titles, when the choice is for a whole new album; `title` is then the album's name */
    album?: string[];
    /** this choice opens other tracks too, so a single isn't offered as a way into all of them */
    shared?: boolean;
    /** what the artist sells, once read */
    stores?: MyStores;
  } = $props();

  const ICONS: Record<Choice, IconName> = { bought: 'tag', supporter: 'heart', signedIn: 'user', members: 'users' };
  const id = $props.id();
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
      ? [{ provider: formatProvider(way.format)?.id ?? '', format: way.format, issuer: way.issuer, good: way.good, kind: 'bundle', title: 'a product no longer in your store', files: 0, forSale: false }] : []);
    return [...listed, ...missing];
  });
  const ticked = (product: StoreProduct) => access.ways.some(way => sameProduct(way, product));
  const offered = $derived(productsFor(products, title, ticked, shared));
  // a bundle picked for a track that's also sold alone shuts out people who bought just the track
  const instead = $derived(shared ? undefined : singleInstead(products, products.filter(ticked), title));
  function pickSingle() {
    if (!instead) return;
    access = instead.bundles.reduce((next, bundle) => setReceipt(next, bundle, false), setReceipt(access, instead.single, true));
  }
  const priceProblem = $derived(checked && purchase ? wayProblem(purchase) : undefined);
  const boughtProblem = $derived(checked && access.bought && !access.ways.some(way => way.kind === 'purchase' || way.kind === 'receipt') ? accessProblem(access) : undefined);
  const downloads = $derived(downloadsFor(access, options.downloads, plyrStorage));
  const sellIssue = $derived(checked ? sellProblem(options.sell) : undefined);

  // what was picked or typed under a choice, so unticking it and coming back doesn't lose it
  let kept: WayDraft[] = [];
  const isFor = (choice: Choice) => (way: WayDraft) => choice === 'bought' ? way.kind === 'receipt' || way.kind === 'purchase' : way.kind === choice;
  function keep() { kept = [...access.ways, ...kept.filter(way => !access.ways.some(now => now.kind === way.kind))]; }
  function alone(value: Audience) { keep(); access = withAudience(access, value); }
  function update(way: WayDraft) { access = { ...access, ways: access.ways.map(item => item.kind === way.kind ? way : item) }; }
  function choose(choice: Choice, on: boolean) {
    keep();
    const ways = audience === 'supporters' ? access.ways : [];
    const before = on ? kept.filter(isFor(choice)) : [];
    const from: AccessDraft = { ...access, closed: true, ways: [...ways, ...before] };
    access = choice === 'bought' ? setBuying(from, on) : setWay(from, choice, on);
    // what they sell under this name is almost always what was bought
    const same = on && choice === 'bought' && !before.length ? offered.find(product => product.forSale && titleKey(product.title) === titleKey(title)) : undefined;
    if (same) access = setReceipt(access, same, true);
    if (on && choice === 'members') queueMicrotask(() => document.getElementById(`${id}-members`)?.focus());
  }
</script>

{#snippet row(title: string, icon: IconName, on: boolean, held: boolean, change: (on: boolean) => void)}
  <label class="row" class:on>
    <input type="checkbox" checked={on} disabled={disabled || !!locked} aria-disabled={held || undefined}
      onclick={event => { if (held) event.preventDefault(); }} onchange={event => change(event.currentTarget.checked)} />
    <span class="dot"><Icon name={icon} size={18} /></span>
    <b>{title}</b>
  </label>
{/snippet}

<section class="access" aria-labelledby="{id}-heading" id="who-can-listen">
  <h2 id="{id}-heading">who can listen</h2>
  {#if locked}<p class="note">{locked}</p>{/if}
  <div role="group" aria-labelledby="{id}-heading">
    {@render row('everyone', 'globe', audience === 'everyone', audience === 'everyone', () => alone('everyone'))}
    {#each CHOICES as item (item.value)}
      {@const on = audience === 'supporters' && chosen(access, item.value)}
      {@render row(item.title, ICONS[item.value], on, on && lastChoice(access, item.value), next => choose(item.value, next))}
      {#if on && item.value === 'bought'}
        <div class="under" role="group" aria-label="bought where?">
          {#each offered as product (product.issuer + product.good)}
            <label class="pill" class:on={ticked(product)}>
              <input type="checkbox" checked={ticked(product)} {disabled} onchange={event => { access = setReceipt(access, product, event.currentTarget.checked); }} />
              <span class="name">{product.title}</span>
              <small>{productLine(product, formatPrice)} on {providerName(product.provider)}</small>
            </label>
          {/each}
          {#if purchase}
            <label class="pill on"><span class="name">plyr.fm</span> $<input class="price" id="{id}-purchase" inputmode="decimal" autocomplete="off" placeholder="5" value={purchase.price} {disabled}
              aria-label="price, in US dollars" aria-invalid={!!priceProblem} aria-describedby={priceProblem ? `${id}-purchase-problem` : undefined}
              oninput={event => update({ kind: 'purchase', price: event.currentTarget.value })} />
              <button type="button" aria-label="stop selling on plyr.fm" {disabled} onclick={() => { access = setWay(access, 'purchase', false); }}><Icon name="x" size={15} /></button></label>
          {/if}
          {#if stores.open.length && !stores.stores.length}<a class="pill" href={resolve('/(app)/get-paid')}><Icon name="plus" size={15} />connect your store</a>{/if}
          {#if instead}<p class="note">{singleInsteadLine(instead, formatPrice)} <button type="button" class="link" {disabled} onclick={pickSingle}>pick it</button></p>{/if}
          {#if priceProblem}<p class="problem" id="{id}-purchase-problem" role="alert">{priceProblem}</p>{/if}
          {#if boughtProblem}<p class="problem" role="alert">{boughtProblem}</p>{/if}
        </div>
      {:else if on && item.value === 'members' && members}
        {@const problem = checked ? wayProblem(members) : undefined}
        <div class="under">
          <input class="line" id="{id}-members" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="their handles. anyone can see this list" value={members.people} {disabled}
            aria-label="people you name" aria-invalid={!!problem} aria-describedby={problem ? `${id}-members-problem` : undefined}
            oninput={event => update({ kind: 'members', people: event.currentTarget.value })} />
          {#if problem}<p class="problem" id="{id}-members-problem" role="alert">{problem}</p>{/if}
        </div>
      {/if}
    {/each}
    {#if !album}{@render row('only you', 'lock', audience === 'only-you', audience === 'only-you', () => alone('only-you'))}{/if}
  </div>
  {#if warning}<p class="warning" role="status">{warning}</p>{/if}
  {#if needsSignIn}<p class="problem">sign in again to allow this. what you typed stays here. <a href={needsSignIn}>sign in again</a></p>{/if}

  {#if !onlyYou(access)}
    <div class="more">
      <label class="setting">
        <b>show in feeds</b>
        <input class="switch" type="checkbox" role="switch" checked={options.listed} {disabled} onchange={event => { options = { ...options, listed: event.currentTarget.checked }; }} />
      </label>
      <label class="setting">
        <b>downloads</b>
        <span class="value">{downloadChoices(access).find(choice => choice.value === downloads)?.title}<Icon name="down" size={15} />
          <select value={downloads} disabled={disabled || plyrStorage} onchange={event => { options = { ...options, downloads: event.currentTarget.value as typeof downloads }; }}>
            {#each downloadChoices(access) as choice (choice.value)}<option value={choice.value}>{choice.title}</option>{/each}
          </select></span>
      </label>
      {#if selling && options.sell}
        <div class="setting sell">
          <input class="line" id="{id}-sell" type="url" inputmode="url" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="https://you.bandcamp.com/track/…" value={options.sell.url} {disabled}
            aria-label="where else you sell it" aria-invalid={!!sellIssue} aria-describedby={sellIssue ? `${id}-sell-problem` : undefined}
            oninput={event => { options = { ...options, sell: { ...options.sell!, url: event.currentTarget.value } }; }} />
          <button type="button" class="round" aria-label="remove where else you sell it" {disabled} onclick={() => { options = { ...options, sell: undefined }; }}><Icon name="x" size={18} /></button>
        </div>
        {#if sellIssue}<p class="problem" id="{id}-sell-problem" role="alert">{sellIssue}</p>{/if}
        {#if needsSettings}<p class="problem">sign in again to save buy links. <a href={needsSettings}>sign in again</a></p>{/if}
      {:else if selling}
        <button type="button" class="setting" {disabled} onclick={() => { options = { ...options, sell: { url: '' } }; queueMicrotask(() => document.getElementById(`${id}-sell`)?.focus()); }}><b>where else you sell it</b><span class="value"><Icon name="plus" size={17} /></span></button>
      {/if}
    </div>
  {/if}
</section>

<style>
  .access { scroll-margin-top: 1rem; min-width: 0; padding: 1.1rem; border: 1px solid var(--line); border-radius: 0.9rem; background: var(--surface); }
  h2 { font-size: var(--t-16); font-weight: 700; margin-bottom: 0.5rem; }
  .row { position: relative; display: flex; align-items: center; gap: 0.85rem; min-height: 3.35rem; color: var(--muted); cursor: pointer; }
  .row b { font-weight: 650; }
  .row.on { color: var(--text); }
  .row > input, .pill > input[type='checkbox'], .value select { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
  .dot { display: grid; place-items: center; flex: none; width: 2.5rem; height: 2.5rem; border-radius: 50%; background: var(--raised); color: var(--muted); transition: background var(--feedback), color var(--feedback); }
  .on > .dot { background: var(--accent); color: var(--on-accent); }
  @media (hover: hover) { .row:hover { color: var(--text); } .row:not(.on):hover > .dot { background: var(--hover); } }
  .row:has(:focus-visible) > .dot, .pill:has(:focus-visible), .value:has(:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; }
  .under { display: flex; flex-wrap: wrap; align-items: center; gap: 0.45rem; padding: 0.1rem 0 0.7rem 3.35rem; }
  .pill { position: relative; display: inline-flex; align-items: center; gap: 0.45rem; min-height: 2.75rem; max-width: 100%; padding: 0 1rem; border-radius: 999px; background: var(--raised); color: var(--muted); font-size: var(--t-14-4); font-weight: 650; cursor: pointer; }
  .pill.on { background: color-mix(in srgb, var(--accent) 16%, transparent); color: var(--accent); }
  .pill .name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pill small { flex: none; font-size: var(--t-13-6); font-weight: 400; opacity: 0.85; }
  .pill .price { width: 3rem; border: 0; outline: 0; background: none; color: inherit; font: inherit; font-size: max(16px, 1rem); }
  .pill button { display: grid; place-items: center; width: 2rem; height: 2.75rem; margin-right: -0.6rem; border: 0; background: none; color: inherit; }
  .line { width: 100%; min-width: 0; min-height: 2.75rem; padding: 0; border: 0; border-bottom: 1px solid var(--line); border-radius: 0; outline: 0; background: none; color: inherit; font-size: max(16px, 1rem); }
  .line:focus { border-color: var(--accent); }
  .more { margin-top: 0.6rem; padding-top: 0.6rem; border-top: 1px solid var(--line); }
  .setting { display: flex; align-items: center; justify-content: space-between; gap: 1rem; width: 100%; min-height: 2.9rem; padding: 0; border: 0; background: none; color: var(--text); font: inherit; text-align: start; cursor: pointer; }
  .setting b { font-weight: 650; }
  .value { position: relative; display: inline-flex; align-items: center; gap: 0.3rem; min-width: 0; color: var(--muted); border-radius: 0.4rem; }
  .value select { font-size: max(16px, 1rem); }
  .round { display: grid; place-items: center; flex: none; width: 2.75rem; height: 2.75rem; margin-right: -0.7rem; border: 0; border-radius: 50%; background: none; color: var(--muted); }
  .switch { appearance: none; flex: none; position: relative; width: 2.6rem; height: 1.5rem; margin: 0; border-radius: 999px; background: var(--hover); cursor: pointer; transition: background var(--feedback); }
  .switch::after { content: ''; position: absolute; left: 0.2rem; top: 0.2rem; width: 1.1rem; height: 1.1rem; border-radius: 50%; background: var(--faint); transition: transform var(--spring-snap-ms) var(--spring-snap); }
  .switch:checked { background: var(--accent); }
  .switch:checked::after { transform: translateX(1.1rem); background: var(--on-accent); }
  .switch:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .note { width: 100%; margin: 0; color: var(--faint); font-size: var(--t-13-6); line-height: 1.4; }
  .link { padding: 0; border: 0; background: none; color: var(--accent); font: inherit; text-decoration: underline; cursor: pointer; }
  .warning { margin: 0.6rem 0 0; padding: 0.7rem 0.85rem; border-radius: 0.8rem; background: color-mix(in srgb, var(--accent) 10%, transparent); font-size: var(--t-14); line-height: 1.4; }
  .problem { width: 100%; margin: 0.2rem 0 0; color: light-dark(#a3271f, #ff8f87); font-size: var(--t-13-6); }
  .problem a { color: inherit; text-decoration: underline; }
</style>
