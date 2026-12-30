import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { redirectSystemPath } from '../app/+native-intent.ts';
import { APP_LINKS } from '../../web/edge/app-links.js';
import type { RequireContext } from 'expo-router/build/types';
import type { getRoutes as buildRouteTree } from 'expo-router/build/getRoutes';
import type { getNavigationConfig as buildNavigationConfig } from 'expo-router/build/getLinkingConfig';
import type { getStateFromPath as parsePath } from 'expo-router/build/fork/getStateFromPath';

const require = createRequire(import.meta.url);
const { getRoutes } = require('expo-router/build/getRoutes') as { getRoutes: typeof buildRouteTree };
const { getNavigationConfig } = require('expo-router/build/getLinkingConfig') as { getNavigationConfig: typeof buildNavigationConfig };
const { getStateFromPath } = require('expo-router/build/fork/getStateFromPath') as { getStateFromPath: typeof parsePath };

const keys = readdirSync(new URL('../app/', import.meta.url), { recursive: true, encoding: 'utf8' })
  .filter(file => /\.tsx?$/.test(file))
  .map(file => './' + file);
const context = Object.assign(() => ({ default: () => null }), { keys: () => keys, resolve: (id: string) => id, id: 'native-test-routes' }) as RequireContext;
const tree = getRoutes(context, { platform: 'ios' });
assert.ok(tree);
const config = getNavigationConfig(tree, true, { sitemap: false, notFound: false });

function focusedRoutes(path: string, from: string[] = []) {
  const names: string[] = [];
  let state = getStateFromPath(path, config, from);
  while (state) {
    const route = state.routes[state.index ?? state.routes.length - 1];
    names.push(route.name);
    state = route.state;
  }
  return names.slice(1);
}

test('a shared detail keeps its source tab, and cold track links open in Home', () => {
  assert.deepEqual(focusedRoutes('/track/1667', ['(main)', '(search)', 'search']), ['(main)', '(search)', 'track/[id]']);
  assert.deepEqual(focusedRoutes('/track/1667'), ['(main)', '(home)', 'track/[id]']);
  assert.deepEqual(focusedRoutes('/queue', ['(main)', '(library)', 'library']), ['(main)', '(library)', 'queue']);
});

test('an upload link works from outside the Upload tab', () => {
  assert.deepEqual(focusedRoutes('/upload?visibility=only-you'), ['(main)', '(home)', 'upload']);
  assert.deepEqual(focusedRoutes('/(main)/(publish)/upload'), ['(main)', '(publish)', 'upload']);
});

test('an address with no screen stays inside the tabs', () => {
  assert.deepEqual(focusedRoutes('/no-such-screen/at-all'), ['(main)', '(home)', '[...missing]']);
  assert.deepEqual(focusedRoutes('/nope', ['(main)', '(library)', 'library']), ['(main)', '(library)', '[...missing]']);
});

test('the OAuth callback stays reachable above the tabs', () => {
  assert.deepEqual(focusedRoutes('/oauth/callback'), ['oauth/callback']);
});

test('the tab layout names every tab, because the router draws no others', () => {
  const layout = readFileSync(new URL('../app/(main)/_layout.tsx', import.meta.url), 'utf8');
  const named = JSON.parse(layout.match(/const TABS = (\[.*\]);/)![1].replaceAll("'", '"')) as string[];
  const tabs = tree.children.find(route => route.route === '(main)')!.children.map(route => route.route);
  assert.deepEqual([...named].sort(), [...new Set(tabs)].sort());
});

test('every tab has a header that knows its first page', () => {
  const header = readFileSync(new URL('../src/TabHeader.tsx', import.meta.url), 'utf8');
  const roots = JSON.parse(header.match(/const ROOTS: .*? = (\{.*\});/)![1].replaceAll("'", '"')) as Record<string, string>;
  const tabs = tree.children.find(route => route.route === '(main)')!.children.map(route => route.route);
  assert.deepEqual(Object.keys(roots).sort(), [...new Set(tabs)].sort());
  for (const [tab, root] of Object.entries(roots)) assert.equal(focusedRoutes(`/(main)/${tab}${root}`)[1], tab);
});

test('the tab list never changes, because a change rebuilds every tab and loses the room kept for our bar', () => {
  const layout = readFileSync(new URL('../app/(main)/_layout.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(layout, /<NativeTabs\.Trigger[^>]*\bhidden/);
});

test('a sign-in coming back to an open app leaves its screen alone', () => {
  const back = 'fm.plyr:/oauth/callback?state=s&code=c';
  assert.equal(redirectSystemPath({ path: back, initial: false }), null);
  assert.equal(redirectSystemPath({ path: back, initial: true }), back);
});

test('a plyr.fm link opens its page, for every address iPhones send to the app', () => {
  // the router drops the site's name from a link before it looks for the page
  const opened = (url: string, from?: string[]) => focusedRoutes(redirectSystemPath({ path: url, initial: !from })!.replace('https://plyr.fm', ''), from);
  const paths = (APP_LINKS.applinks.details[0].components as { '/': string; exclude?: boolean }[]).filter(link => !link.exclude).map(link => link['/']);
  assert.ok(paths.length > 5);
  for (const path of paths) {
    const page = path.replace('/icon-packs/?*', '/icon-packs/did:plc:abc/3n2zqt').replace('?*', 'something');
    assert.ok(!opened('https://plyr.fm' + page).includes('[...missing]'), page);
  }
  assert.deepEqual(opened('https://plyr.fm/track/1667'), ['(main)', '(home)', 'track/[id]']);
  assert.deepEqual(opened('https://plyr.fm/jam/did:plc:abc~k3y?track=trk_a.b', ['(main)', '(search)', 'search']), ['(main)', '(search)', 'jam/[room]']);
});
