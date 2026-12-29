const WAITS = [2_000, 5_000, 15_000, 30_000, 60_000];

/**
 * Asks again a while after a failure, a little later each time, then leaves it alone:
 * the app asks once more by itself when it comes back online or to the front.
 */
export function retries(run: () => void, waits: readonly number[] = WAITS) {
	let failures = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	return {
		/** it failed: try again after the next wait */
		again() {
			clearTimeout(timer);
			if (failures < waits.length) timer = setTimeout(run, waits[failures++]);
		},
		/** it worked, or nobody needs it any more: the next failure starts from the shortest wait */
		stop() {
			clearTimeout(timer);
			failures = 0;
		}
	};
}
