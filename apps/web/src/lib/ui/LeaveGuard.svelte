<script lang="ts">
  import { beforeNavigate, goto } from '$app/navigation';
  import { forDialog } from './back-closes';
  import Sheet from './Sheet.svelte';

  /** Asks before a page with unsaved work is left, by a link, a tab or the back button. */
  let { when, question = 'discard your unsaved changes?', discard = 'discard changes', keep = 'keep editing' }: {
    /** there is something to lose, and nothing is saving it */
    when: boolean; question?: string; discard?: string; keep?: string;
  } = $props();
  let sheet: Sheet;
  let go: (() => void) | undefined;
  let leaving = false;

  /** Asks the same thing for a way out that isn't a navigation. */
  export function ask(then: () => void) {
    if (!when) { then(); return; }
    go = then;
    sheet.show();
  }

  /** Leaves without asking, for a press that already says so. */
  export async function leave(then: () => void | Promise<void>) {
    leaving = true;
    try { await then(); } finally { leaving = false; }
  }

  beforeNavigate(navigation => {
    const { delta, from, to, type } = navigation;
    // closing the tab can't be answered here, and a jump within the page loses nothing
    if (!when || leaving || type === 'leave' || forDialog(navigation) || (to?.url.pathname === from?.url.pathname && to?.url.search === from?.url.search)) return;
    navigation.cancel();
    ask(() => {
      leaving = true;
      // back stays back, so the history isn't one page longer
      if (delta) history.go(delta);
      else if (to) void goto(to.url);
    });
  });
</script>

<Sheet bind:this={sheet} title={question} onclose={() => { go = undefined; }}>
  <div class="actions">
    <button type="button" class="text-button leave" onclick={() => { const then = go; sheet.close(); then?.(); }}>{discard}</button>
    <button type="button" class="text-button" onclick={() => sheet.close()}>{keep}</button>
  </div>
</Sheet>

<style>
  .actions { display: flex; flex-wrap: wrap; gap: 0.5rem; padding: 0 0.6rem 0.4rem; }
  .leave { color: #ef4444; }
</style>
