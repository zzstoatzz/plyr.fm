<script lang="ts">
  let { explicit = $bindable(false), sexual = $bindable(false), disabled = false }: { explicit: boolean; sexual: boolean; disabled?: boolean } = $props();
</script>

<label class="switch">
  <span><b>explicit</b><small>strong language, violence, sex or drug references. shows an E next to the title.</small></span>
  <input type="checkbox" role="switch" bind:checked={explicit} {disabled} />
</label>
<label class="switch">
  <span><b>sexual content</b><small>kept off home, tags and search. it still plays from its link and your profile.</small></span>
  <input type="checkbox" role="switch" bind:checked={sexual} {disabled} />
</label>

<style>
  .switch { display: flex; align-items: center; justify-content: space-between; gap: 1rem; cursor: pointer; }
  .switch span { display: grid; gap: 0.15rem; }
  .switch small { color: var(--muted); font-size: var(--t-13-6); line-height: 1.35; }
  .switch input { appearance: none; flex: none; position: relative; width: 2.6rem; height: 1.5rem; margin: 0; border-radius: 999px; background: var(--hover); cursor: pointer; transition: background var(--feedback); }
  .switch input::after { content: ''; position: absolute; left: 0.2rem; top: 0.2rem; width: 1.1rem; height: 1.1rem; border-radius: 50%; background: var(--faint); transition: transform var(--spring-snap-ms) var(--spring-snap); }
  .switch input:checked { background: var(--accent); }
  .switch input:checked::after { transform: translateX(1.1rem); background: var(--on-accent); }
  .switch input:disabled { opacity: 0.5; cursor: default; }
</style>
