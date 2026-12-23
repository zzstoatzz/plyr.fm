import type { PackIcon } from '@plyr/next-core/icon-packs';
import type { SwappableIcon } from '@plyr/next-core/icons';

const key = 'plyr-next:icon-pack';

/** a drawing ready to stand in for an icon: a picture, or a shape to fill with the text color */
export type Painted = { src: string; shape: boolean; off?: string };
export type WornIcons = Partial<Record<SwappableIcon, Painted>>;
/** the pack as it was when last read, and its drawings painted for `look` (its colors and accent). `uri` is a `draft:` id for a pack that's only on this device. */
export type Worn = { uri: string; name: string; from: PackIcon[]; checked: number; look: string; icons: WornIcons };

/** The pack in use, kept painted on this device so the first frame already wears it. The code that loads and paints one (wear.ts) comes only for people who pick a pack. */
let current = $state.raw<Worn | null>(typeof localStorage === 'undefined' ? null : saved());
export const wornPack = () => current;
export const wornIcon = (name: string): Painted | undefined => current?.icons[name as SwappableIcon];

function saved(): Worn | null {
	try {
		const value = JSON.parse(localStorage.getItem(key) ?? 'null') as Worn | null;
		return value && typeof value.uri === 'string' && Array.isArray(value.from) && value.icons && typeof value.icons === 'object' ? value : null;
	} catch { return null; }
}

export function keepWorn(next: Worn | null) {
	current = next;
	try {
		if (next) localStorage.setItem(key, JSON.stringify(next));
		else localStorage.removeItem(key);
	} catch {}
}
