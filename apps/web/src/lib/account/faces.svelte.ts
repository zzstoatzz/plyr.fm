import { catalogRevision, subscribeCatalogChanges } from '@plyr/next-core/catalog/changes';
import { accountIdentity } from '$lib/api';

export type Face = { avatar?: string; name?: string };

// each account's name and picture as last seen, kept between visits so the account menu
// draws everyone at once, then looked up again once per page load and after a profile edit made here
const facesKey = 'plyr-next:account-faces';

function saved(): Record<string, Face> {
	try {
		const value: unknown = JSON.parse(localStorage.getItem(facesKey) ?? '{}');
		if (!value || typeof value !== 'object') return {};
		const kept: Record<string, Face> = {};
		for (const [did, face] of Object.entries(value)) {
			if (!face || typeof face !== 'object') continue;
			const { avatar, name } = face as Record<string, unknown>;
			kept[did] = { avatar: typeof avatar === 'string' ? avatar : undefined, name: typeof name === 'string' ? name : undefined };
		}
		return kept;
	} catch { return {}; }
}

export const faces: Record<string, Face> = $state(saved());
const asked = new Set<string>();
const watched = new Set<string>();

function save() {
	try { localStorage.setItem(facesKey, JSON.stringify(faces)); } catch {}
}

export function lookUp(did: string) {
	if (asked.has(did)) return;
	asked.add(did);
	void accountIdentity(did, new AbortController().signal)
		.then(found => { faces[did] = found; save(); })
		.catch(() => { asked.delete(did); });
	if (watched.has(did)) return;
	watched.add(did);
	let seen = catalogRevision(did, 'profile');
	subscribeCatalogChanges(did, () => {
		if (seen === catalogRevision(did, 'profile')) return;
		seen = catalogRevision(did, 'profile');
		asked.delete(did);
		lookUp(did);
	});
}

export function forgetFace(did: string) {
	delete faces[did];
	save();
}

export function forgetFaces() {
	for (const did of Object.keys(faces)) delete faces[did];
	try { localStorage.removeItem(facesKey); } catch {}
}
