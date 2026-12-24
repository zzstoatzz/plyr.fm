import { inkOf, matchAccent, unlit, type Pixels } from './icon-pack-pixels.ts';
import { draftFrom, ICON_SLOTS, ICON_SWITCHES, loadIconPack, standingIcons, wearableIcons, type Doodle, type FreshDoodle, type IconPack, type PackDraft, type PackIcon } from './icon-packs.ts';
import type { SwappableIcon } from './icons.ts';

/** `iconColors`: every drawing in shades of the wearer's accent, or the way it was drawn */
export type Colors = { iconColors: 'accent' | 'drawn'; accent: string };
export type Picture = Pick<Doodle, 'did' | 'image'> | FreshDoodle;
/** a drawing ready to stand in for an icon: a picture, or a shape to fill with the text color */
export type Painted = { src: string; shape: boolean; off?: string };
export type WornIcons = Partial<Record<SwappableIcon, Painted>>;
/** the pack as it was when last read, and its drawings painted for `look` (its colors and accent). `uri` is a `draft:` id for a pack that's only on this device. */
export type Worn = { uri: string; name: string; from: PackIcon[]; checked: number; look: string; icons: WornIcons };
/** a pack nobody else has seen, kept on this device */
export type LocalPack = PackDraft & { id: string };
export const isLocalPack = (id: string) => id.startsWith('draft:');
export const newLocalId = () => `draft:${Date.now()}`;

/**
 * What someone wearing `on` changes: the pack they kept on this device, or a copy of a published one that isn't
 * kept (no `id`) until they change something. null when it's gone.
 */
export async function draftOf(on: string, did: string | null, localPacks: () => Promise<LocalPack[]>): Promise<{ id: string; draft: PackDraft } | null> {
	if (!on) return { id: '', draft: { name: 'my icons', icons: {} } };
	const packs = await localPacks().catch(error => { if (isLocalPack(on)) throw error; return []; });
	// a published pack can have changes here that weren't shared yet
	const kept = packs.find(pack => pack.id === on || pack.editing?.uri === on);
	if (kept) { const { id, ...draft } = kept; return { id, draft }; }
	const pack = isLocalPack(on) ? null : await loadIconPack(on);
	return pack && { id: '', draft: draftFrom(pack, pack.did === did) };
}

export function savedWorn(saved: string | null): Worn | null {
	try {
		const value = JSON.parse(saved ?? 'null') as Worn | null;
		return value && typeof value.uri === 'string' && Array.isArray(value.from) && value.icons && typeof value.icons === 'object' ? value : null;
	} catch { return null; }
}

/** drawings kept painted while the app is open, so wearing a pack you were just looking at doesn't paint it again */
const KEPT = 400;

/**
 * Paints drawings as icons. Each app brings `trimmed`, a drawing's pixels without the paper around it, and `url`,
 * those pixels as a picture it can show. Where painting is slow, `turn` waits until the app has had a moment for people.
 */
export function painter<T extends Pixels>(trimmed: (picture: Picture) => Promise<T | null>, url: (pixels: Pixels) => string, turn?: () => Promise<void>) {
	const cut = new Map<string, Promise<T | null>>(), done = new Map<string, Promise<Painted | null>>();
	/** the same work once: a failure is forgotten, so the next ask tries again */
	function once<R>(kept: Map<string, Promise<R>>, id: string, make: () => Promise<R>) {
		let made = kept.get(id);
		if (!made) {
			if (kept.size >= KEPT) kept.delete(kept.keys().next().value!);
			kept.set(id, made = make());
			made.catch(() => kept.delete(id));
		}
		return made;
	}

	return function paint(picture: Picture, slot: SwappableIcon | undefined, colors: Colors): Promise<Painted | null> {
		const id = 'png' in picture ? picture.png : picture.image;
		const { iconColors, accent } = colors, pressable = !!slot && ICON_SWITCHES.includes(slot);
		return once(done, `${lookOf(colors)} ${pressable} ${id}`, async () => {
			const drawing = await once(cut, id, () => trimmed(picture));
			if (!drawing) return null;
			await turn?.();
			const ink = inkOf(drawing);
			if (ink === 'plain' || (ink === 'color' && iconColors === 'accent')) return { src: url(drawing), shape: true };
			return {
				src: url(iconColors === 'accent' ? matchAccent(drawing, accent) : drawing), shape: false,
				...(pressable ? { off: url(unlit(drawing)) } : {})
			};
		});
	};
}

const DAY = 24 * 60 * 60 * 1000;
const lookOf = (colors: Colors) => colors.iconColors === 'accent' ? colors.accent : 'drawn';

/** Puts packs on and takes them off. Each app brings how it paints a drawing and where it keeps the painted set. */
export function wardrobe({ worn, keep, paint, localPack }: {
	worn: () => Worn | null; keep: (next: Worn | null) => void;
	paint: (picture: Picture, slot: SwappableIcon, colors: Colors) => Promise<Painted | null>;
	localPack?: (id: string) => Promise<LocalPack | undefined>;
}) {
	let latest: AbortController | undefined;

	/**
	 * Puts a pack on, or repaints the one in use. It's read again once a day, so an edited pack
	 * changes and a deleted drawing goes; offline, the one on this device stays as it is.
	 */
	async function wear(uri: string, colors: Colors, known?: IconPack): Promise<void> {
		if (isLocalPack(uri)) {
			if (worn()?.uri === uri && worn()?.look === lookOf(colors)) return;
			const pack = await localPack?.(uri).catch(() => undefined);
			if (pack) await wearLocal(pack, colors);
			return;
		}
		latest?.abort();
		const { signal } = latest = new AbortController();
		const look = lookOf(colors);
		const now = worn();
		const same = !known && now?.uri === uri;
		const fresh = same && Date.now() - now.checked < DAY;
		if (fresh && now.look === look) return;
		try {
			let from = now?.from ?? [], name = now?.name ?? '', checked = now?.checked ?? 0;
			if (!fresh) {
				const pack = known ?? await loadIconPack(uri, signal);
				if (signal.aborted) return;
				if (!pack) { keep(null); return; }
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
			keep({ uri, name, from, checked: missed ? 0 : checked, look, icons });
		} catch (error) {
			if (!signal.aborted) console.warn('icon pack did not load', error);
		}
	}

	/** Wears a pack that's only on this device. Drawings already painted come from memory, so each change shows at once. */
	async function wearLocal(pack: LocalPack, colors: Colors): Promise<void> {
		latest?.abort();
		const { signal } = latest = new AbortController();
		const painted = await Promise.all(ICON_SLOTS.map(async slot => {
			const icon = pack.icons[slot] && await paint(pack.icons[slot], slot, colors).catch(() => null);
			return icon ? [{ slot, icon }] : [];
		}));
		if (signal.aborted) return;
		const icons = Object.fromEntries(wearableIcons(painted.flat()).map(({ slot, icon }) => [slot, icon]));
		keep({ uri: pack.id, name: pack.name, from: [], checked: Date.now(), look: lookOf(colors), icons });
	}

	function takeOff() {
		latest?.abort();
		keep(null);
	}

	return { wear, wearLocal, takeOff };
}
