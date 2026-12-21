<script lang="ts">
	import { marqueePlan } from '@plyr/next-core/marquee';
	import { reducedMotion, reducedMotionQuery } from '$lib/motion';

	/** One line that never wraps: text wider than its line glides through it on a loop, or ends in an ellipsis with reduced motion. */
	let { text }: { text: string } = $props();
	let box = $state<HTMLElement>();
	let line = $state<HTMLElement>();
	let reel = $state<HTMLElement>();
	let boxWidth = $state(0);
	let textWidth = $state(0);
	let reduced = $state(false);
	const plan = $derived(marqueePlan(textWidth, boxWidth, reduced));

	$effect(() => {
		if (!box || !line) return;
		void text;
		const measure = () => { boxWidth = box!.clientWidth; textWidth = line!.getBoundingClientRect().width; };
		const motion = matchMedia(reducedMotionQuery);
		const motionChanged = () => { reduced = reducedMotion(); };
		const resized = new ResizeObserver(measure);
		resized.observe(box);
		resized.observe(line);
		motionChanged();
		measure();
		motion.addEventListener('change', motionChanged);
		return () => { resized.disconnect(); motion.removeEventListener('change', motionChanged); };
	});

	$effect(() => {
		if (!reel || !plan) return;
		const cycle = plan.holdMs + plan.travelMs;
		const animation = reel.animate([
			{ transform: 'translateX(0)', offset: 0 },
			{ transform: 'translateX(0)', offset: plan.holdMs / cycle },
			{ transform: `translateX(${-plan.distance}px)`, offset: 1 }
		], { duration: cycle, iterations: Infinity });
		return () => animation.cancel();
	});
</script>

<span class="marquee" class:moving={!!plan} bind:this={box}>
	<span class="reel" bind:this={reel} style:gap={plan ? `${plan.gap}px` : undefined}><span bind:this={line}>{text}</span>{#if plan}<span aria-hidden="true">{text}</span>{/if}</span>
</span>

<style>
	.marquee { display: block; max-width: 100%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
	.moving { text-overflow: clip; mask-image: linear-gradient(to right, black calc(100% - 1.25rem), transparent); }
	.moving .reel { display: inline-flex; }
</style>
