<script lang="ts">
	import { pressLabel, type PlayContext } from '@plyr/next-core/play-context';
	import { contextPress, contextState, pressContext } from '$lib/play-control.svelte';
	import Icon from './Icon.svelte';

	let { context, start, name, class: className = 'primary-button', text = false, size, disabled = false }: {
		context: PlayContext; start: () => void;
		/** what plays, for the accessible label: "Pause stellz" */
		name: string;
		class?: string; text?: boolean; size?: number; disabled?: boolean;
	} = $props();
	const playState = $derived(contextState(context));
	const does = $derived(contextPress(context));
</script>

<button type="button" class={className} data-play-state={playState} aria-label={pressLabel(does, name)} {disabled} onclick={() => pressContext(context, start)}>
	<Icon name={{ play: 'play', pause: 'pause', add: 'add', added: 'done' }[does] as 'play'} {size} />{#if text}{' '}{{ play: 'play', pause: 'pause', add: 'add to jam', added: 'in the jam' }[does]}{/if}
</button>
