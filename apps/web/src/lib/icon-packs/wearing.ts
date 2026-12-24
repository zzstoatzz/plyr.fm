import { isLocalPack, type LocalPack } from '@plyr/next-core/icon-pack-wearing';
import type { IconPack } from '@plyr/next-core/icon-packs';
import { prefs, setPrefs } from '$lib/prefs.svelte';
import { takeOff, wear, wearLocal } from './wear';
import { wornPack } from './worn.svelte';

/** what's on now: a pack's uri, the id of one that's only on this device, or '' for plyr.fm's own */
export const wearing = () => prefs.iconPack || (isLocalPack(wornPack()?.uri ?? '') ? wornPack()!.uri : '');

export async function wearPack(pack: IconPack) {
	takeOff();
	setPrefs({ iconPack: pack.uri });
	await wear(pack.uri, prefs, pack);
}

/** other devices go back to plyr.fm's icons: they don't have this pack */
export async function wearDraft(pack: LocalPack) {
	if (prefs.iconPack) setPrefs({ iconPack: '' });
	await wearLocal(pack, prefs);
}

export function wearOurs() {
	takeOff();
	setPrefs({ iconPack: '' });
}
