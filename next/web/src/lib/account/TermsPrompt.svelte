<script lang="ts">
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { termsCopy } from '@plyr/next-core/terms';
  import { signOutHere } from '$lib/auth';
  import { terms } from './terms.svelte';

  // Covers the app until the signed-in account accepts the current terms or signs out.
  // The terms and privacy pages stay readable: the prompt steps aside on them and comes back after.
  let dialog: HTMLDialogElement;
  let leaving = $state(false);
  const titleId = $props.id();
  const ask = $derived(terms.state.ask);
  const copy = $derived(ask ? termsCopy[ask] : null);
  const reading = $derived(page.url.pathname === resolve('/(app)/terms') || page.url.pathname === resolve('/(app)/privacy'));

  $effect(() => {
    if (ask && !reading && !dialog.open) dialog.showModal();
    else if ((!ask || reading) && dialog.open) dialog.close();
  });

  $effect(() => {
    const again = () => { if (document.visibilityState === 'visible') void terms.check(); };
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  });

  async function signOut() {
    leaving = true;
    const still = await signOutHere().catch(() => false);
    leaving = false;
    if (!still) await goto(resolve('/'));
  }
</script>

<dialog bind:this={dialog} class="terms" aria-labelledby={titleId} data-player-no-pull oncancel={event => event.preventDefault()} onclose={() => { if (ask && !reading) dialog.showModal(); }}>
  {#if copy}
    <h2 id={titleId}>{copy.title}</h2>
    <p class="lead">{copy.lead}</p>
    <ul>{#each copy.points as point (point.label)}<li><b>{point.label}</b><span>{point.text}</span></li>{/each}</ul>
    <a class="full" href={resolve('/(app)/terms')}>read the full terms <span aria-hidden="true">→</span></a>
    <p class="also">and the <a href={resolve('/(app)/privacy')}>privacy policy</a></p>
    {#if terms.state.error}<p class="error" role="alert">{terms.state.error}</p>{/if}
    <div class="actions">
      <button class="text-button out" type="button" disabled={terms.state.busy || leaving} onclick={signOut}>sign out</button>
      <button class="go" type="button" disabled={terms.state.busy || leaving} onclick={() => terms.accept()}>{terms.state.busy ? 'saving…' : copy.accept}</button>
    </div>
  {/if}
</dialog>

<style>
  .terms { width: min(28rem, calc(100% - 2rem)); max-height: calc(100dvh - 2rem); overflow-y: auto; padding: 1.6rem 1.6rem 1.3rem; border: 1px solid var(--line); border-radius: 1rem; background: var(--surface); color: var(--text); box-shadow: 0 1.25rem 3.5rem rgb(0 0 0 / 0.35); }
  .terms::backdrop { background: rgb(0 0 0 / 0.6); }
  h2 { margin: 0 0 0.25rem; font-size: 1.5rem; line-height: 1.15; }
  .lead { margin: 0 0 1rem; color: var(--muted); font-size: var(--t-15); }
  ul { display: grid; gap: 0.75rem; margin: 0 0 0.75rem; padding: 0.9rem 1rem; list-style: none; border: 1px solid var(--line); border-radius: 0.75rem; background: var(--raised); }
  li { display: grid; gap: 0.1rem; line-height: 1.35; }
  li b { font-size: var(--t-15); }
  li span { color: var(--muted); font-size: var(--t-15); }
  .full { display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; min-height: 2.9rem; margin: 0 0 0.45rem; padding: 0 1rem; border: 1px solid var(--line); border-radius: 0.75rem; color: var(--text); font-weight: 700; text-decoration: none; }
  .full span { color: var(--accent); }
  .full:hover { background: var(--hover); }
  .also { margin: 0 0 1.2rem; color: var(--muted); font-size: var(--t-15); }
  .also a { color: var(--accent); text-decoration: underline; text-underline-offset: 3px; }
  .error { margin: 0 0 0.75rem; color: var(--text); font-size: var(--t-15); }
  .actions { display: flex; justify-content: flex-end; align-items: center; gap: 0.6rem; }
  .go { min-height: 2.75rem; padding: 0 1.3rem; border: 0; border-radius: 999px; background: var(--accent); color: var(--on-accent); font-weight: 700; }
  .go:hover:not(:disabled) { filter: brightness(1.08); }
  .out { color: var(--muted); padding-inline: 1rem; border-radius: 999px; }
  @media (max-width: 720px) {
    .terms { width: 100%; max-width: 100%; margin: auto 0 0; border-width: 1px 0 0; border-radius: 1.25rem 1.25rem 0 0; padding: 1.4rem 1.4rem max(1.4rem, env(safe-area-inset-bottom)); max-height: 90dvh; }
    .actions { flex-direction: column-reverse; align-items: stretch; }
    .go { min-height: 3rem; }
  }
</style>
