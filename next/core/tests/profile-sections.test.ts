import assert from 'node:assert/strict';
import test from 'node:test';
import { profileSections, sectionPage, type ProfileInput, type SectionPage } from '../src/catalog/profile-sections.ts';

const has = (count: number): SectionPage => ({ count, loading: false, error: false });
const loading: SectionPage = { count: 0, loading: true, error: false };
const input = (change: Partial<ProfileInput> = {}): ProfileInput => ({
  authReady: true, owner: false, asVisitor: false, showLikes: false,
  pages: { tracks: has(0), albums: has(0), playlists: has(0), likes: has(0) },
  ...change,
});

test('nobody is the owner until the account is known, and nothing is shown yet', () => {
  const view = profileSections(input({ authReady: false, owner: true, pages: { tracks: has(3), albums: has(0), playlists: has(0), likes: has(9) } }));
  assert.equal(view.ready, false);
  assert.deepEqual(view.sections, []);
  assert.deepEqual(view.fetch, ['tracks', 'albums', 'playlists']);
  assert.equal(view.invite, undefined);
});

test('a visitor sees only what exists, and likes only when shown', () => {
  const pages = { tracks: has(0), albums: has(0), playlists: has(2), likes: has(5) };
  assert.deepEqual(profileSections(input({ pages })).sections, ['playlists']);
  assert.deepEqual(profileSections(input({ pages })).fetch, ['tracks', 'albums', 'playlists']);
  assert.deepEqual(profileSections(input({ pages, showLikes: true })).sections, ['playlists', 'likes']);
});

test('a visitor asking for hidden likes gets the first section instead, and likes are never fetched', () => {
  const view = profileSections(input({ requested: 'likes', pages: { tracks: has(4), albums: has(0), playlists: has(0), likes: loading } }));
  assert.equal(view.selected, 'tracks');
  assert.ok(!view.fetch.includes('likes'));
});

test('a visitor with nothing to see gets no tabs', () => {
  const view = profileSections(input());
  assert.equal(view.ready, true);
  assert.deepEqual(view.sections, []);
  assert.equal(view.selected, undefined);
});

test('tabs wait until every first page a visitor could see has answered', () => {
  const view = profileSections(input({ pages: { tracks: has(0), albums: loading, playlists: has(1), likes: has(0) } }));
  assert.equal(view.ready, false);
  assert.deepEqual(view.sections, []);
});

test('a section that failed to load still shows, so it can be retried', () => {
  const view = profileSections(input({ pages: { tracks: { count: 0, loading: false, error: true }, albums: has(0), playlists: has(0), likes: has(0) } }));
  assert.deepEqual(view.sections, ['tracks']);
});

test('the owner sees every tab, empty ones included, and the asked-for tab', () => {
  const view = profileSections(input({ owner: true, requested: 'albums' }));
  assert.deepEqual(view.sections, ['tracks', 'albums', 'playlists', 'likes']);
  assert.equal(view.selected, 'albums');
  assert.ok(view.fetch.includes('likes'));
});

test('the owner is invited when visitors see nothing, or when their likes are hidden', () => {
  assert.deepEqual(profileSections(input({ owner: true })).invite, { kind: 'nothing', hasLikes: false });
  assert.deepEqual(profileSections(input({ owner: true, pages: { tracks: has(0), albums: has(0), playlists: has(0), likes: has(3) } })).invite, { kind: 'nothing', hasLikes: true });
  assert.deepEqual(profileSections(input({ owner: true, pages: { tracks: has(2), albums: has(0), playlists: has(0), likes: has(3) } })).invite, { kind: 'likes', hasLikes: true });
  assert.equal(profileSections(input({ owner: true, pages: { tracks: has(2), albums: has(0), playlists: has(0), likes: has(0) } })).invite, undefined);
  assert.equal(profileSections(input({ owner: true, showLikes: true })).invite, undefined);
  assert.equal(profileSections(input({ owner: true, pages: { tracks: loading, albums: has(0), playlists: has(0), likes: has(3) } })).invite, undefined);
});

test('the owner previewing as a visitor gets the visitor rule and no invite', () => {
  const view = profileSections(input({ owner: true, asVisitor: true, pages: { tracks: has(1), albums: has(0), playlists: has(0), likes: has(3) } }));
  assert.deepEqual(view.sections, ['tracks']);
  assert.equal(view.invite, undefined);
});

test('unavailable albums and playlists do not count for visitors', () => {
  const page = sectionPage({ data: [{ open: false }, { open: true }], loading: false }, item => item.open);
  assert.deepEqual(page, { count: 1, loading: false, error: false });
  assert.deepEqual(sectionPage({ data: [], loading: false, error: 'could not load' }), { count: 0, loading: false, error: true });
});
