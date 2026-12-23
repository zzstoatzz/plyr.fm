import { ICON_SLOTS, loadIconPack, standingIcons, wearableIcons, type IconPack } from '@plyr/next-core/icon-packs';
import type { SwappableIcon } from '@plyr/next-core/icons';
import { isLocalPack, localPack, type LocalPack } from '$lib/storage/icon-pack-storage';
import { paint, type Colors } from './paint';
import { keepWorn, wornPack, type Painted } from './worn.svelte';

const DAY = 24 * 60 * 60 * 1000;

const lookOf = (colors: Colors) => colors.iconColors === 'accent' ? colors.accent : 'drawn';

let latest: AbortController | undefined;

/**
 * Puts a pack on, or repaints the one in use. It's read again once a day, so an edited pack
 * changes and a deleted drawing goes; offline, the one on this device stays as it is.
 */
export async function wear(uri: string, colors: Colors, known?: IconPack): Promise<void> {
	if (isLocalPack(uri)) {
		if (wornPack()?.uri === uri && wornPack()?.look === lookOf(colors)) return;
		const pack = await localPack(uri).catch(() => undefined);
		if (pack) await wearLocal(pack, colors);
		return;
	}
	latest?.abort();
	const { signal } = latest = new AbortController();
	const look = lookOf(colors);
	const now = wornPack();
	const same = !known && now?.uri === uri;
	const fresh = same && Date.now() - now.checked < DAY;
	if (fresh && now.look === look) return;
	try {
		let from = now?.from ?? [], name = now?.name ?? '', checked = now?.checked ?? 0;
		if (!fresh) {
			const pack = known ?? await loadIconPack(uri, signal);
			if (signal.aborted) return;
			if (!pack) { keepWorn(null); return; }
			from = await standingIcons(pack.icons, signal);
			name = pack.name;
			checked = Date.now();
		}
		const painted = new Map<SwappableIcon, Painted>();
		let missed = false;
		await Promise.all(from.map(async ({ slot, drawing, image }) => {
			try {
				const icon = await paint({ did: drawing.uri.split('/')[2], image }, slot, colors);
				if (icon) painted.set(slot, icon);
			} catch { missed = true; }
		}));
		// a drawing that didn't load is plyr.fm's icon for now, and the next visit tries again
		if (signal.aborted || (missed && same)) return;
		const icons = Object.fromEntries(wearableIcons([...painted.keys()].map(slot => ({ slot }))).map(({ slot }) => [slot, painted.get(slot)]));
		keepWorn({ uri, name, from, checked: missed ? 0 : checked, look, icons });
	} catch (error) {
		if (!signal.aborted) console.warn('icon pack did not load', error);
	}
}

/** Wears a pack that's only on this device. Drawings already painted come from memory, so each change shows at once. */
export async function wearLocal(pack: LocalPack, colors: Colors): Promise<void> {
	latest?.abort();
	const { signal } = latest = new AbortController();
	const painted = await Promise.all(ICON_SLOTS.map(async slot => {
		const icon = pack.icons[slot] && await paint(pack.icons[slot], slot, colors).catch(() => null);
		return icon ? [{ slot, icon }] : [];
	}));
	if (signal.aborted) return;
	const icons = Object.fromEntries(wearableIcons(painted.flat()).map(({ slot, icon }) => [slot, icon]));
	keepWorn({ uri: pack.id, name: pack.name, from: [], checked: Date.now(), look: lookOf(colors), icons });
}

export function takeOff() {
	latest?.abort();
	keepWorn(null);
}
