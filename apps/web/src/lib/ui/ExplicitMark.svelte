<script lang="ts">
  let { large = false }: { large?: boolean } = $props();
</script>

<span class="explicit" class:large role="img" aria-label="explicit" title="explicit">E</span>

<style>
  .explicit { display: inline-grid; place-items: center; flex: none; width: 1rem; height: 1rem; margin-inline-start: 0.4rem; border-radius: 0.2rem; background: var(--muted); color: var(--bg); font-size: var(--t-10-5); font-weight: 800; line-height: 1; vertical-align: middle; }
  .large { width: 1.4rem; height: 1.4rem; border-radius: 0.3rem; font-size: var(--t-14); }
</style>
