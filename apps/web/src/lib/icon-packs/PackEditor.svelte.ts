import { draftFrom, ICON_SLOTS, loadIconPack, type Doodle, type FreshDoodle, type PackDraft } from '@plyr/next-core/icon-packs';
import type { SwappableIcon } from '@plyr/next-core/icons';
import { dropLocalPack, isLocalPack, keepLocalPack, localPack, localPacks, newLocalId, type LocalPack } from '$lib/storage/icon-pack-storage';
import { wearDraft, wearing } from './wearing';

/**
 * Changes the pack you're wearing. Your first change to someone else's makes it a pack of your own that
 * credits theirs, and every change is worn and kept on this device as you make it.
 */
export class PackEditor {
	draft = $state<PackDraft>();
	/** set once there's something of yours to keep */
	id = $state('');
	gone = $state(false);
	stuck = $state(false);
	readonly count = $derived(ICON_SLOTS.filter(slot => this.draft?.icons[slot]).length);

	async open(did: string | null) {
		const on = wearing();
		if (!on) { this.draft = { name: 'my icons', icons: {} }; return; }
		if (isLocalPack(on)) {
			const kept = await localPack(on);
			if (kept) this.#take(kept);
			else this.gone = true;
			return;
		}
		// changes to a published pack that weren't shared yet
		const kept = (await localPacks().catch(() => [])).find(pack => pack.editing?.uri === on);
		if (kept) { this.#take(kept); return; }
		const pack = await loadIconPack(on);
		if (pack) this.draft = draftFrom(pack, pack.did === did);
		else this.gone = true;
	}

	#take({ id, ...draft }: LocalPack) {
		this.id = id;
		this.draft = draft;
	}

	set(slot: SwappableIcon, icon?: Doodle | FreshDoodle) {
		if (!this.draft) return;
		if (icon) this.draft.icons[slot] = icon;
		else delete this.draft.icons[slot];
		return this.keep();
	}

	async keep() {
		if (!this.draft) return;
		this.id ||= newLocalId();
		const pack = { ...$state.snapshot(this.draft) as PackDraft, id: this.id };
		// a browser that won't store it still wears it until the page closes
		await Promise.all([wearDraft(pack), keepLocalPack(pack).then(() => { this.stuck = false; }, () => { this.stuck = true; })]);
	}

	async drop() {
		if (this.id) await dropLocalPack(this.id);
	}
}
