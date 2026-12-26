const QUIET_MS = 2 * 60_000;
let touched = 0;

/** Whether someone is at this page: it shows, and was touched or opened in the last two minutes. */
export function inUse() { return document.visibilityState === 'visible' && performance.now() - touched < QUIET_MS; }

/** Calls `back` when someone comes back to this page after leaving it alone or out of sight. */
export function watchUse(back: () => void) {
	const touch = () => {
		const away = !inUse();
		touched = performance.now();
		if (away) back();
	};
	const show = () => {
		if (document.visibilityState !== 'visible') return;
		touched = performance.now();
		back();
	};
	const events = ['pointerdown', 'pointermove', 'keydown'] as const;
	touched = performance.now();
	for (const event of events) window.addEventListener(event, touch, { passive: true, capture: true });
	document.addEventListener('visibilitychange', show);
	return () => {
		for (const event of events) window.removeEventListener(event, touch, { capture: true });
		document.removeEventListener('visibilitychange', show);
	};
}
