<script lang="ts">
	import { prefs, setPrefs } from '$lib/prefs.svelte';
	const choices = [{ value: 'accent', label: 'match my accent' }, { value: 'drawn', label: 'as drawn' }] as const;
</script>

<fieldset>
	<legend class="sr-only">drawing colors</legend>
	{#each choices as { value, label } (value)}
		<label><input type="radio" name="icon-colors" {value} checked={prefs.iconColors === value} onchange={() => setPrefs({ iconColors: value })} /><span>{label}</span></label>
	{/each}
</fieldset>

<style>
	fieldset { display: flex; flex-wrap: wrap; gap: 0.5rem; margin: 0; padding: 0; border: 0; }
	label { position: relative; cursor: pointer; }
	input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
	span { display: grid; place-items: center; min-height: 2.75rem; padding: 0 1rem; border: 1px solid var(--line); border-radius: 999px; background: var(--surface); font-size: var(--t-14-4); }
	input:checked + span { border-color: var(--accent); color: var(--accent); }
	input:focus-visible + span { outline: 2px solid var(--accent); outline-offset: 2px; }
	.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
</style>
