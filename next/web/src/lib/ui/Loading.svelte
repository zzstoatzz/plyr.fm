<script lang="ts">
	// plyr's wave. the look lives in app.html (shared with the boot screen); it fades in after a
	// beat, so fast loads never flash it. `page` stands in for a whole page: centred in the space the page will fill.
	let { size = 'md', label = 'loading', inline = false, page = false }: { size?: 'sm' | 'md' | 'lg'; label?: string; inline?: boolean; page?: boolean } =
		$props();
</script>

<div class="loading" class:inline class:page role="status">
	<span class="wave {size === 'md' ? '' : size}" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
	<span class="label">{label}</span>
</div>

<style>
	.loading {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: var(--s-md);
		padding: var(--s-5xl) var(--s-lg);
	}
	.loading.page {
		justify-content: center;
		min-height: calc(100dvh - var(--chrome-bottom, 0px));
	}
	.loading.inline {
		flex-direction: row;
		justify-content: center;
		padding: var(--s-lg);
	}
	.label {
		font-size: var(--t-14);
		color: var(--c-600);
		letter-spacing: 0.01em;
		animation: wave-in var(--fade-slow) 0.3s ease-out both;
	}
</style>
