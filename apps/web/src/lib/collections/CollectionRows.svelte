<script lang="ts">
	import { tick } from 'svelte';
	import type { Track } from '@plyr/next-core/api';
	import { dragRows } from '$lib/drag-rows.svelte';
	import TrackRow from '$lib/TrackRow.svelte';
	import Icon from '$lib/ui/Icon.svelte';

	/** A playlist's or album's tracks. Editing them happens on these same rows, with the queue's drag. */
	let { rows, name, label, numbered = false, edit }: {
		rows: { key: string; track: Track | null }[];
		name: string;
		/** what the queue calls this list when a row plays it */
		label?: string;
		/** an album's rows show their place instead of the cover they all share */
		numbered?: boolean;
		edit?: { move: (from: number, to: number) => void; remove: (index: number) => void; locked: boolean };
	} = $props();

	const tracks = $derived(rows.flatMap(row => row.track ? [row.track] : []));
	const titleOf = (track: Track | null) => track ? track.metadata.title || 'untitled' : 'track unavailable';
	let list: HTMLOListElement;
	let said = $state('');
	const items = () => [...list.children] as HTMLElement[];
	const drag = dragRows({
		rows: items,
		indexOf: row => items().indexOf(row),
		name: row => row.dataset.rowKey!,
		source: () => rows,
		canMove: () => !!edit && !edit.locked,
		move: (from, to) => edit?.move(from, to)
	});

	async function moveUp(index: number) {
		const row = items()[index], title = titleOf(rows[index].track);
		drag.glide(() => edit?.move(index, index - 1));
		await tick();
		said = `${title} is now ${index} of ${rows.length}`;
		// a keyboard follows the row it moved, and goes on to the next control once there is nowhere further up
		(row.querySelector<HTMLElement>('.move:not(:disabled)') ?? row.querySelector<HTMLElement>('.remove'))?.focus();
	}

	async function remove(index: number) {
		drag.glide(() => edit?.remove(index));
		await tick();
		items()[Math.min(index, rows.length - 1)]?.querySelector<HTMLElement>('.remove')?.focus({ preventScroll: true });
	}
</script>

<section class="members" aria-label={`${name} tracks`}>
<ol role="list" class="one-line-rows" class:numbered class:editing={!!edit} bind:this={list} use:drag.holdScroll={!!edit}>
	{#each rows as row, index (row.key)}
		<li data-row-key={row.key} class:lifted={drag.index === index} class:dragging={drag.active} style={drag.shift(index)}
			onclickcapture={drag.clickCapture} oncontextmenu={edit ? drag.contextMenu : undefined}
			onpointerdown={event => drag.pressStart(event, index)} onpointermove={drag.pressMove}
			onpointerup={event => drag.pressEnd(event, true)} onpointercancel={event => drag.pressEnd(event, false)}>
			{#snippet controls()}
				{@const title = titleOf(row.track)}
				<!-- for keyboards and screen readers; pointers drag the row or the handle -->
				<button class="icon-button move" type="button" aria-label={`Move ${title} up`} title="move up" disabled={edit?.locked || index === 0} onclick={() => moveUp(index)}><Icon name="down" size={16} /></button>
				<button class="icon-button remove" type="button" aria-label={`Remove ${title}`} title="remove" disabled={edit?.locked} onclick={() => remove(index)}><Icon name="remove" size={18} /></button>
				<span class="drag-handle" aria-hidden="true" onpointerdown={event => { event.stopPropagation(); drag.pressStart(event, index, true); }}>⠿</span>
			{/snippet}
			{#if row.track}<TrackRow track={row.track} collection={tracks} {label} number={numbered ? index + 1 : undefined} editing={edit ? controls : undefined} />
			{:else}<div class="unavailable">{#if numbered}<span class="number">{index + 1}</span>{/if}<span class="what">track unavailable</span>{#if edit}{@render controls()}{/if}</div>{/if}
		</li>
	{/each}
</ol>
<span class="sr-only" role="status">{said}</span>
</section>

<style>
	.members { position: relative; }
	ol { display: grid; gap: 0.15rem; margin: 0; padding: 0; list-style: none; }
	ol.numbered { gap: 0; }
	/* as wide as the row inside it, so a lifted one is the row's own shape */
	li { --reach: 0.75rem; position: relative; margin-inline: calc(-1 * var(--reach)); padding-inline: var(--reach); border: 1px solid transparent; border-width: 0; border-radius: 0.6rem; }
	/* a straight hairline inside the row's padding, not a border that curls up at the rounded hover corners */
	.numbered li:not(:last-child)::after { content: ''; position: absolute; inset: auto var(--reach) 0; height: 1px; background: var(--line); pointer-events: none; }
	.editing li { touch-action: pan-y pinch-zoom; -webkit-touch-callout: none; user-select: none; -webkit-user-select: none; cursor: grab; }
	.editing li.dragging { cursor: grabbing; transition: transform var(--spring-snap-ms) var(--spring-snap); }
	.editing li.lifted { z-index: 2; transition: none; background: var(--raised); box-shadow: 0 0 0 1px var(--accent), 0 0.6rem 1.4rem rgb(0 0 0 / 0.25); }
	.editing li.lifted::after { opacity: 0; }
	.unavailable { display: flex; align-items: center; gap: 0.75rem; min-height: 4.65rem; color: var(--muted); }
	.numbered .unavailable { min-height: 3.5rem; }
	.what { flex: 1; min-width: 0; }
	.number { width: 2.25rem; text-align: center; color: var(--faint); font-variant-numeric: tabular-nums; }
	.remove { color: var(--muted); }
	/* the six dots fill only the top of their line, so they're let down to the middle */
	.drag-handle { display: grid; padding-top: 0.2rem; place-items: center; min-width: 2.25rem; height: 2.75rem; touch-action: none; cursor: grab; color: var(--muted); }
	.dragging .drag-handle { cursor: grabbing; }
	.move :global(svg) { transform: rotate(180deg); }
	.move:not(:focus-visible) { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); }
	.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
	@media (max-width: 520px) { li { --reach: 0.5rem; } }
</style>
