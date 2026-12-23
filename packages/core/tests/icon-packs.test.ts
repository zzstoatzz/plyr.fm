import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drawnBox, inkOf, matchAccent, unlit, type Pixels } from '../src/icon-pack-pixels.ts';
import { DOODL_ICON_PACK, draftFrom, hasIconPackGrant, ICON_PACK_SCOPE_PARTS, ICON_SLOTS, iconPackRecord, isIconPackUri, parseIconPack, PLYR_ICON_APP, saveIconPack, wearableIcons, type Doodle } from '../src/icon-packs.ts';
import type { SwappableIcon } from '../src/icons.ts';
import type { RepoRpc } from '../src/publishing/repo-rpc.ts';

const uri = `at://did:plc:drawer/${DOODL_ICON_PACK}/3n5cyluqj562p`;
const drawing = { uri: 'at://did:plc:other/tech.waow.doodl.drawing/3n3dfddyauoki', cid: 'bafyreidrawing' };
const icon = (slot: string) => ({ slot, drawing, image: 'bafkreiimage' });
const value = { name: ' frogs ', app: PLYR_ICON_APP, icons: [icon('home'), icon('play')], createdAt: '2026-12-23T07:00:00Z' };

function pixels(...colors: [number, number, number, number][]): Pixels {
	return { data: new Uint8ClampedArray(colors.flat()), width: colors.length, height: 1 };
}
const at = (image: Pixels, index: number) => [...image.data.slice(index * 4, index * 4 + 4)];

test('a pack keeps the icons plyr.fm knows, once each, and drops the rest', () => {
	const pack = parseIconPack({ uri, cid: 'bafyreipack', value: { ...value, icons: [icon('home'), icon('home'), icon('delete'), { slot: 'play' }, null, icon('atlas')] } });
	assert.equal(pack?.name, 'frogs');
	assert.deepEqual(pack?.icons.map(item => item.slot), ['home', 'atlas']);
});

test('a record that is not a pack for plyr.fm is nothing', () => {
	for (const bad of [{ ...value, app: 'at://did:plc:x/tech.waow.doodl.app/status' }, { ...value, name: ' ' }, { ...value, icons: [] }, null]) assert.equal(parseIconPack({ uri, cid: 'c', value: bad }), null);
	assert.equal(parseIconPack({ uri: 'at://did:plc:drawer/tech.waow.doodl.drawing/3n5cyluqj562p', cid: 'c', value }), null);
	assert.ok(isIconPackUri(uri));
	assert.ok(!isIconPackUri('at://plyr.fm/tech.waow.doodl.iconpack/3n5cyluqj562p'));
});

test('half a pair is not worn', () => {
	assert.deepEqual(wearableIcons([{ slot: 'home' }, { slot: 'play' }, { slot: 'like' }, { slot: 'liked' }]).map(item => item.slot), ['home', 'like', 'liked']);
});

test('a remix credits the pack it came from; an edit is the same pack', () => {
	const pack = parseIconPack({ uri, cid: 'bafyreipack', value })!;
	assert.deepEqual(draftFrom(pack, false).parent, { uri, cid: 'bafyreipack' });
	assert.equal(draftFrom(pack, false).editing, undefined);
	assert.deepEqual(draftFrom(pack, true).editing, { uri, cid: 'bafyreipack' });
	assert.equal((draftFrom(pack, true).icons.home as Doodle).did, 'did:plc:other');
});

test('saving an edit keeps when it was made, its parent, and what plyr.fm does not know', () => {
	const previous = { ...value, parent: drawing, later: 1, icons: [icon('home'), icon('future')] };
	const record = iconPackRecord({ name: 'toads', icons: {} }, [icon('play') as never], '2027-01-01T00:00:00Z', previous);
	assert.deepEqual(record, { ...previous, $type: DOODL_ICON_PACK, name: 'toads', icons: [icon('play'), icon('future')] });
});

test('publishing saves each new drawing once, even when it takes two tries', async () => {
	const calls: { method: string; input: Record<string, unknown> }[] = [];
	let refuse = true;
	const rpc = { post: async (method: string, { input }: { input: Record<string, unknown> }) => {
		calls.push({ method, input });
		if (method.endsWith('uploadBlob')) return { ok: true, data: { blob: { $type: 'blob', ref: { $link: 'bafkreinew' } } } };
		if (input.collection === DOODL_ICON_PACK && refuse) return { ok: false, status: 500, data: { error: 'InternalServerError' } };
		return { ok: true, data: { uri: `at://did:plc:me/${input.collection}/3new`, cid: 'bafyreinew' } };
	} } as unknown as RepoRpc;
	const draft = { name: 'mine', icons: { home: { png: btoa('png'), source: '{}' }, atlas: { drawing, image: 'bafkreiimage', did: 'did:plc:other' } } as Partial<Record<IconSlot, Doodle | { png: string; source: string }>> };
	const keep = (slot: SwappableIcon, saved: Doodle) => { draft.icons[slot] = saved; };
	await assert.rejects(saveIconPack(rpc, 'did:plc:me', draft, keep));
	refuse = false;
	await saveIconPack(rpc, 'did:plc:me', draft, keep);
	assert.equal(calls.filter(call => call.input.collection === 'tech.waow.doodl.drawing').length, 1);
	const record = calls.at(-1)!.input.record as { icons: { slot: string; image: string }[] };
	assert.deepEqual(record.icons.map(item => [item.slot, item.image]), [['home', 'bafkreinew'], ['atlas', 'bafkreiimage']]);
});

test('the grant is recognized however a host writes it', () => {
	assert.ok(hasIconPackGrant(`atproto ${ICON_PACK_SCOPE_PARTS.join(' ')}`));
	assert.ok(hasIconPackGrant('atproto repo?collection=tech.waow.doodl.drawing&collection=tech.waow.doodl.iconpack'));
	assert.ok(!hasIconPackGrant('atproto repo:tech.waow.doodl.drawing?action=create'));
	assert.ok(!hasIconPackGrant('atproto blob:*/*'));
});

test('matching an accent turns inks into its shades and leaves paper and outlines alone', () => {
	const drawn = pixels([23, 59, 64, 255], [255, 255, 255, 255], [103, 224, 163, 255], [255, 111, 145, 255], [40, 120, 80, 255], [103, 224, 163, 90], [0, 0, 0, 0]);
	const rose = matchAccent(drawn, '#f894b8');
	assert.deepEqual(at(rose, 0), at(drawn, 0));
	assert.deepEqual(at(rose, 1), at(drawn, 1));
	for (const ink of [2, 3, 4]) { const [r, g, b] = at(rose, ink); assert.ok(r > g && r > b, `${r},${g},${b}`); }
	// a darker ink stays the darker one, and see-through edges stay see-through
	assert.ok(at(rose, 4)[0] < at(rose, 2)[0]);
	assert.equal(at(rose, 5)[3], 90);
	assert.deepEqual(at(rose, 6), [0, 0, 0, 0]);
	const gray = at(matchAccent(drawn, '#808080'), 2);
	assert.ok(Math.max(...gray.slice(0, 3)) - Math.min(...gray.slice(0, 3)) < 3);
	const off = at(unlit(drawn), 3);
	assert.ok(Math.max(...off.slice(0, 3)) - Math.min(...off.slice(0, 3)) < 16);
});

test('one ink is a shape, a few inks are a picture', () => {
	assert.equal(inkOf(pixels([20, 20, 20, 255], [22, 20, 21, 120], [0, 0, 0, 0])), 'plain');
	assert.equal(inkOf(pixels([240, 60, 80, 255], [240, 60, 80, 40])), 'color');
	assert.equal(inkOf(pixels([240, 60, 80, 255], [60, 200, 90, 255])), 'many');
});

test('the empty paper around a drawing is found', () => {
	const image: Pixels = { data: new Uint8ClampedArray(5 * 4 * 4), width: 5, height: 4 };
	for (const [x, y] of [[1, 1], [3, 2]]) image.data[(y * 5 + x) * 4 + 3] = 255;
	assert.deepEqual(drawnBox(image), { x: 1, y: 1, width: 3, height: 2 });
	assert.equal(drawnBox({ ...image, data: new Uint8ClampedArray(80) }), null);
	assert.equal(ICON_SLOTS.length, 31);
});
