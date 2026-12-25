import type { Did } from './auth-state.ts';
import { ICON_GROUPS, type SwappableIcon } from './icons.ts';
import { blobUrl, pdsEndpoint } from './identity.ts';
import { createRecord, putRecord, repoOk, uploadRepoBlob, type RepoRpc } from './publishing/repo-rpc.ts';

/**
 * Icon packs: drawings made in doodl (doodl.waow.tech), worn in place of plyr.fm's icons.
 * A pack is a record in its maker's account that points at anyone's drawings. The records
 * are doodl's, so any app can have packs; which icons plyr.fm lets go of is icons.ts.
 */
export const DOODL = 'https://doodl.waow.tech';
export const DOODL_PAD = `${DOODL}/pad.html`;
export const DOODL_DRAWING = 'tech.waow.doodl.drawing';
export const DOODL_ICON_PACK = 'tech.waow.doodl.iconpack';
const DOODL_MODERATION = `at://did:plc:6ovtwazlv3puzj4aqai52xgc/tech.waow.doodl.moderation/self`;
/** asked for only when someone publishes an icon pack: save the drawings and the pack to their account. */
export const ICON_PACK_SCOPE_PARTS = [`repo:${DOODL_DRAWING}?action=create`, `repo:${DOODL_ICON_PACK}?action=create&action=update&action=delete`] as const;

export const PLYR_DID = 'did:plc:vs3hnzq2daqbszxlysywzy54';
/** plyr.fm's list of icons, which every pack made for it names */
export const PLYR_ICON_APP = `at://${PLYR_DID}/tech.waow.doodl.app/plyr.fm`;

/** every icon a pack can stand in for, by the key packs store */
export const ICON_SLOTS: readonly SwappableIcon[] = ICON_GROUPS.flatMap(group => [...group.icons]);
const labels: Partial<Record<SwappableIcon, string>> = { devices: 'play on', add_to_queue: 'add to queue', add_to_playlist: 'add to playlist' };
export const iconLabel = (slot: SwappableIcon) => labels[slot] ?? slot;
/** two states of one button: half a pair would swap between a drawing and plyr.fm's icon as you press it */
export const ICON_PAIRS: readonly (readonly [SwappableIcon, SwappableIcon])[] = [['play', 'pause'], ['previous', 'next'], ['like', 'liked'], ['volume', 'muted']];
/** buttons that are on or off: their drawing loses its color while off */
export const ICON_SWITCHES: readonly SwappableIcon[] = ['repeat', 'queue', 'comment'];
/** the icons on a pack's card */
const FACE: readonly SwappableIcon[] = ['home', 'search', 'library', 'radio', 'atlas', 'stats', 'settings', 'play', 'pause', 'liked', 'comment', 'share', 'repeat', 'edit', 'close'];
/** the fifteen on this pack's card: one with a few icons leads with those */
export const packFace = (icons: Partial<Record<SwappableIcon, unknown>>) =>
	[...FACE.filter(slot => icons[slot]), ...ICON_SLOTS.filter(slot => icons[slot] && !FACE.includes(slot)), ...FACE.filter(slot => !icons[slot])].slice(0, 15);
export const packSize = (count: number) => count === ICON_SLOTS.length ? 'every icon' : count === 1 ? '1 icon' : `${count} icons`;

type StrongRef = { uri: string; cid: string };
export type PackIcon = { slot: SwappableIcon; drawing: StrongRef; image: string };
export type IconPack = { uri: string; cid: string; did: string; rkey: string; name: string; icons: PackIcon[]; parent?: StrongRef; createdAt: string; record: Record<string, unknown> };
/** a drawing someone can put in a pack */
export type Doodle = { drawing: StrongRef; image: string; did: string; name?: string };
/** a drawing just made, not saved to an account yet */
export type FreshDoodle = { png: string; source: string };
export type PackDraft = { name: string; icons: Partial<Record<SwappableIcon, Doodle | FreshDoodle>>; editing?: StrongRef; parent?: StrongRef };

const PACK_URI = new RegExp(`^at://(did:[a-z]+:[A-Za-z0-9._:%-]+)/${DOODL_ICON_PACK.replaceAll('.', '\\.')}/([A-Za-z0-9._:~-]{1,512})$`);
export const isIconPackUri = (value: unknown): value is string => typeof value === 'string' && value.length <= 512 && PACK_URI.test(value);
export const iconPackUri = (did: string, rkey: string) => `at://${did}/${DOODL_ICON_PACK}/${rkey}`;

const didOf = (uri: string) => uri.split('/')[2];
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const strongRef = (value: unknown): value is StrongRef => object(value) && typeof value.uri === 'string' && value.uri.startsWith('at://did:') && typeof value.cid === 'string';

/** null for a record that isn't a pack for plyr.fm. Icons it can't use are left out. */
export function parseIconPack(record: { uri: string; cid?: string; value: unknown }): IconPack | null {
	const { uri, cid, value } = record;
	const [, did, rkey] = PACK_URI.exec(uri) ?? [];
	if (!did || !cid || !object(value) || value.app !== PLYR_ICON_APP || typeof value.name !== 'string' || !value.name.trim() || !Array.isArray(value.icons)) return null;
	const icons: PackIcon[] = [];
	for (const icon of value.icons.slice(0, 128)) {
		if (!object(icon) || !strongRef(icon.drawing) || typeof icon.image !== 'string') continue;
		const slot = icon.slot as SwappableIcon;
		if (!ICON_SLOTS.includes(slot) || icons.some(known => known.slot === slot)) continue;
		icons.push({ slot, drawing: { uri: icon.drawing.uri, cid: icon.drawing.cid }, image: icon.image });
	}
	if (!icons.length) return null;
	return { uri, cid, did, rkey, name: value.name.trim(), icons, parent: strongRef(value.parent) ? value.parent : undefined, createdAt: typeof value.createdAt === 'string' ? value.createdAt : '', record: value };
}

/** the other half of a pair this pack is missing, so neither half is worn */
export function missingPair(slot: SwappableIcon, has: (slot: SwappableIcon) => boolean): SwappableIcon | undefined {
	const pair = ICON_PAIRS.find(pair => pair.includes(slot));
	const other = pair?.find(item => item !== slot);
	return other && has(slot) && !has(other) ? other : undefined;
}

export function wearableIcons<T extends { slot: SwappableIcon }>(icons: readonly T[]): T[] {
	const has = (slot: SwappableIcon) => icons.some(icon => icon.slot === slot);
	return icons.filter(icon => !missingPair(icon.slot, has));
}

/** a drawing's picture, sized by doodl, from any page */
export const doodleImage = (did: string, image: string, width = 256) => `${DOODL}/img/${did}/${image}?w=${width}&fmt=png`;
/** straight from its maker's account, for when doodl can't be reached */
export const doodleOriginal = blobUrl;

/** Whether doodl's drawing pad is there to draw on. Its site answers any address it doesn't have with the app itself, so the page has to say what it is. */
export const hasDoodlePad = () => fetch(DOODL_PAD).then(async response => response.ok && (await response.text()).includes('<title>doodl pad</title>')).catch(() => false);

/** The pad for an app's own colors, each `#` and six hex digits. */
export const padUrl = ({ theme, accent, onAccent }: { theme: string; accent: string; onAccent: string }) =>
	`${DOODL_PAD}?${new URLSearchParams({ theme, accent: accent.slice(1), 'on-accent': onAccent.slice(1) })}`;

/** What the pad just said: it's ready, or here's a drawing. It signs nobody in and saves nothing (doodl's docs/pad.md). */
export function padMessage(data: unknown): 'ready' | FreshDoodle | undefined {
	if (typeof data !== 'string') return;
	let message: unknown;
	try { message = JSON.parse(data); } catch { return; }
	if (!object(message)) return;
	const { type, png, source } = message;
	if (type === 'doodl.pad.ready') return 'ready';
	if (type === 'doodl.pad.drawing' && typeof png === 'string' && typeof source === 'string') return { png, source };
}

type Stored = { uri: string; cid: string; value: Record<string, unknown> };

async function getJson(url: string, signal?: AbortSignal): Promise<unknown> {
	const response = await fetch(url, { signal });
	if (!response.ok) throw Object.assign(new Error(`${new URL(url).host} answered ${response.status}`), { status: response.status });
	return response.json();
}

const gone = (error: unknown) => object(error) && (error.status === 400 || error.status === 404);

/** null when the account no longer has the record; throws when nobody could say */
async function readRecord(uri: string, signal?: AbortSignal): Promise<Stored | null> {
	const [, , repo, collection, rkey] = uri.split('/');
	const query = new URLSearchParams({ repo, collection, rkey });
	try { return await getJson(`${await pdsEndpoint(repo)}/xrpc/com.atproto.repo.getRecord?${query}`, signal) as Stored; }
	catch (error) { if (gone(error)) return null; throw error; }
}

async function listed(did: string, collection: string, cursor?: string, limit = 60, signal?: AbortSignal) {
	const query = new URLSearchParams({ repo: did, collection, limit: String(limit), ...(cursor ? { cursor } : {}) });
	return await getJson(`${await pdsEndpoint(did)}/xrpc/com.atproto.repo.listRecords?${query}`, signal) as { records: Stored[]; cursor?: string };
}

let hidden: Promise<Set<string>> | undefined;
/** packs and drawings doodl's moderators took down */
export function hiddenDoodles(): Promise<Set<string>> {
	return hidden ??= readRecord(DOODL_MODERATION).then(record => {
		const list = record?.value.hidden;
		return new Set((Array.isArray(list) ? list : []).flatMap(item => object(item) && typeof item.uri === 'string' ? [item.uri] : []));
	}).catch(error => { hidden = undefined; throw error; });
}

const without = (pack: IconPack | null, hide: Set<string>): IconPack | null => {
	if (!pack || hide.has(pack.uri)) return null;
	const icons = pack.icons.filter(icon => !hide.has(icon.drawing.uri));
	return icons.length ? { ...pack, icons } : null;
};

export async function loadIconPack(uri: string, signal?: AbortSignal): Promise<IconPack | null> {
	if (!isIconPackUri(uri)) return null;
	const [record, hide] = await Promise.all([readRecord(uri, signal), hiddenDoodles()]);
	return without(record && parseIconPack(record), hide);
}

/** Leaves out drawings that were deleted, or drawn over since the pack was saved. One that can't be checked right now stays. */
export async function standingIcons(icons: readonly PackIcon[], signal?: AbortSignal): Promise<PackIcon[]> {
	const kept = await Promise.all(icons.map(async icon => {
		try {
			const record = await readRecord(icon.drawing.uri, signal);
			return !!record && imageOf(record.value) === icon.image;
		} catch (error) { if (signal?.aborted) throw error; return true; }
	}));
	return icons.filter((_, at) => kept[at]);
}

export async function accountIconPacks(did: string, signal?: AbortSignal): Promise<IconPack[]> {
	const [page, hide] = await Promise.all([listed(did, DOODL_ICON_PACK, undefined, 100, signal), hiddenDoodles()]);
	return page.records.flatMap(record => without(parseIconPack(record), hide) ?? []);
}

/** Everyone's packs for plyr.fm, newest first, found through the links their records make to it. */
export async function browseIconPacks(cursor?: string, signal?: AbortSignal): Promise<{ packs: IconPack[]; cursor?: string }> {
	const query = new URLSearchParams({ subject: PLYR_ICON_APP, source: `${DOODL_ICON_PACK}:app`, limit: '24', ...(cursor ? { cursor } : {}) });
	const page = await getJson(`https://constellation.microcosm.blue/xrpc/blue.microcosm.links.getBacklinks?${query}`, signal) as { records: { did: string; rkey: string }[]; cursor?: string | null };
	// one account host being down hides its packs, not everyone's
	const packs = await Promise.all(page.records.map(({ did, rkey }) => loadIconPack(iconPackUri(did, rkey), signal).catch(error => { if (signal?.aborted) throw error; return null; })));
	return { packs: packs.filter(pack => !!pack), cursor: page.cursor ?? undefined };
}

function imageOf(value: Record<string, unknown>): string | undefined {
	const image = value.image;
	return object(image) && object(image.ref) && typeof image.ref.$link === 'string' ? image.ref.$link : undefined;
}

export async function accountDoodles(did: string, cursor?: string, signal?: AbortSignal): Promise<{ doodles: Doodle[]; cursor?: string }> {
	const [page, hide] = await Promise.all([listed(did, DOODL_DRAWING, cursor, 60, signal), hiddenDoodles()]);
	return { cursor: page.cursor, doodles: page.records.flatMap(({ uri, cid, value }) => {
		const image = imageOf(value);
		return image && !hide.has(uri) ? [{ drawing: { uri, cid }, image, did, name: typeof value.name === 'string' ? value.name : undefined }] : [];
	}) };
}

/** Drawings people chose to show in doodl. They come without a record version, which `settleDoodle` adds when one is picked. */
export async function exploreDoodles(cursor?: string, signal?: AbortSignal): Promise<{ doodles: Doodle[]; cursor?: string }> {
	const query = new URLSearchParams({ limit: '60', ...(cursor ? { cursor } : {}) });
	const page = await getJson(`${DOODL}/api/explore?${query}`, signal) as { items: { did: string; rkey: string; thumbUrl: string }[]; cursor?: string | null };
	return { cursor: page.cursor ?? undefined, doodles: page.items.flatMap(({ did, rkey, thumbUrl }) => {
		const image = /\/img\/[^/]+\/([a-z0-9]+)/.exec(thumbUrl)?.[1];
		return image ? [{ drawing: { uri: `at://${did}/${DOODL_DRAWING}/${rkey}`, cid: '' }, image, did }] : [];
	}) };
}

/** null when the drawing is gone */
export async function settleDoodle(doodle: Doodle): Promise<Doodle | null> {
	if (doodle.drawing.cid) return doodle;
	const record = await readRecord(doodle.drawing.uri);
	const image = record && imageOf(record.value);
	return image ? { ...doodle, drawing: { uri: record.uri, cid: record.cid }, image } : null;
}

export const isFresh = (icon: Doodle | FreshDoodle): icon is FreshDoodle => 'png' in icon;

/** each icon's drawing, for showing a pack */
export const packPictures = (pack: Pick<IconPack, 'icons'>): Partial<Record<SwappableIcon, Pick<Doodle, 'did' | 'image'>>> =>
	Object.fromEntries(pack.icons.map(({ slot, drawing, image }) => [slot, { did: didOf(drawing.uri), image }]));

export function draftFrom(pack: IconPack, mine: boolean): PackDraft {
	const icons = Object.fromEntries(pack.icons.map(({ slot, drawing, image }) => [slot, { drawing, image, did: didOf(drawing.uri) }]));
	return mine
		? { name: pack.name, icons, editing: { uri: pack.uri, cid: pack.cid } }
		: { name: `${pack.name} remix`, icons, parent: { uri: pack.uri, cid: pack.cid } };
}

/** What the pack's record says; the parts of an existing one that plyr.fm doesn't know stay in it. */
export function iconPackRecord(draft: PackDraft, icons: PackIcon[], createdAt: string, previous?: Record<string, unknown>): Record<string, unknown> {
	const known = new Set<string>(ICON_SLOTS);
	const others = Array.isArray(previous?.icons) ? previous.icons.filter(icon => object(icon) && typeof icon.slot === 'string' && !known.has(icon.slot)) : [];
	return {
		...(draft.parent ? { parent: draft.parent } : {}), createdAt, ...previous,
		$type: DOODL_ICON_PACK, name: draft.name.trim(), app: PLYR_ICON_APP, icons: [...icons, ...others]
	};
}

/**
 * Saves new drawings as doodl drawings, then the pack. `onsaved` hears each drawing that made
 * it, so trying again after a failure doesn't save the same one twice.
 */
export async function saveIconPack(rpc: RepoRpc, did: Did, draft: PackDraft, onsaved: (slot: SwappableIcon, doodle: Doodle) => void): Promise<string> {
	const icons: PackIcon[] = [];
	const createdAt = new Date().toISOString();
	const upload = async (bytes: Uint8Array, type: string) => (await repoOk(uploadRepoBlob(rpc, { input: bytes.slice().buffer, headers: { 'content-type': type } }))).blob;
	for (const slot of ICON_SLOTS) {
		let icon = draft.icons[slot];
		if (!icon) continue;
		if (isFresh(icon)) {
			const image = await upload(Uint8Array.from(atob(icon.png), char => char.charCodeAt(0)), 'image/png') as { ref: { $link: string } | { toString(): string } };
			const source = await upload(new TextEncoder().encode(icon.source), 'application/vnd.waow.doodl.source+json');
			const drawing = await repoOk(createRecord(rpc, { input: { repo: did, collection: DOODL_DRAWING, record: { $type: DOODL_DRAWING, image, source, name: iconLabel(slot), createdAt } } }));
			icon = { drawing: { uri: drawing.uri, cid: drawing.cid }, image: '$link' in image.ref ? image.ref.$link : image.ref.toString(), did };
			onsaved(slot, icon);
		}
		icons.push({ slot, drawing: icon.drawing, image: icon.image });
	}
	if (!draft.editing) return (await repoOk(createRecord(rpc, { input: { repo: did, collection: DOODL_ICON_PACK, record: iconPackRecord(draft, icons, createdAt) } }))).uri;
	const current = await readRecord(draft.editing.uri);
	const rkey = draft.editing.uri.split('/')[4];
	return (await repoOk(putRecord(rpc, { input: { repo: did, collection: DOODL_ICON_PACK, rkey, record: iconPackRecord(draft, icons, createdAt, current?.value), ...(current ? { swapRecord: current.cid } : {}) } }))).uri;
}

export async function deleteIconPack(rpc: RepoRpc, pack: Pick<IconPack, 'did' | 'rkey' | 'cid'>): Promise<void> {
	await repoOk(rpc.post('com.atproto.repo.deleteRecord', { input: { repo: pack.did as Did, collection: DOODL_ICON_PACK, rkey: pack.rkey, swapRecord: pack.cid } }));
}

/** whether a session may publish packs; hosts may write a repo grant as `repo:x` or `repo?collection=x`, and leave out the actions when it has all of them */
export function hasIconPackGrant(scope: string): boolean {
	const allows = (collection: string, wanted: string[]) => {
		const actions = scope.split(' ').flatMap(part => {
			const [type, query] = part.split('?'), grant = new URLSearchParams(query);
			if (type !== `repo:${collection}` && !(type === 'repo' && grant.getAll('collection').includes(collection))) return [];
			const named = grant.getAll('action');
			return named.length ? named : ['create', 'update', 'delete'];
		});
		return wanted.every(action => actions.includes(action));
	};
	return allows(DOODL_DRAWING, ['create']) && allows(DOODL_ICON_PACK, ['create', 'update', 'delete']);
}
