import { savedWorn, type Painted, type Worn } from '@plyr/next-core/icon-pack-wearing';
import type { SwappableIcon } from '@plyr/next-core/icons';

const key = 'plyr-next:icon-pack';

/** The pack in use, kept painted on this device so the first frame already wears it. The code that loads and paints one (wear.ts) comes only for people who pick a pack. */
let current = $state.raw<Worn | null>(typeof localStorage === 'undefined' ? null : saved());
export const wornPack = () => current;
export const wornIcon = (name: string): Painted | undefined => current?.icons[name as SwappableIcon];

function saved(): Worn | null {
	try { return savedWorn(localStorage.getItem(key)); } catch { return null; }
}

export function keepWorn(next: Worn | null) {
	current = next;
	try {
		if (next) localStorage.setItem(key, JSON.stringify(next));
		else localStorage.removeItem(key);
	} catch {}
}
