import { parseSeen, seenKey } from '@plyr/next-core/behaviors/hints';
import { auth } from './auth';

export type HintId = 'now-playing.more-below' | 'queue.reorder' | 'you-tab.hold';

// every instance of a hint shares one seen state, so dismissing it in one place hides it everywhere
const SEEN_EVENT = 'plyr:hint-seen';

/**
 * A one-time hint's seen state for the signed-in account (or signed-out visitor) on this device.
 * It reads as seen until the account is known, so a hint never flashes before it is ruled out.
 * Call it while a component initialises.
 */
export function oneTimeHint(id: HintId) {
	let seen = $state(true);
	let key: string | undefined;
	function read() {
		const account = auth.getAuth();
		if (!account.ready) return;
		const next = seenKey(account.did ?? null);
		if (next === key) return;
		key = next;
		try { seen = parseSeen(localStorage.getItem(next)).has(id); }
		catch { seen = true; }
	}
	$effect(() => {
		read();
		const unsubscribe = auth.subscribe(read);
		const heard = (event: Event) => { if ((event as CustomEvent<HintId>).detail === id) seen = true; };
		addEventListener(SEEN_EVENT, heard);
		return () => { unsubscribe(); removeEventListener(SEEN_EVENT, heard); };
	});
	return {
		get seen() { return seen; },
		dismiss() {
			if (seen) return;
			seen = true;
			dispatchEvent(new CustomEvent(SEEN_EVENT, { detail: id }));
			if (!key) return;
			try {
				const stored = parseSeen(localStorage.getItem(key));
				stored.add(id);
				localStorage.setItem(key, JSON.stringify([...stored]));
			} catch {}
		},
	};
}
