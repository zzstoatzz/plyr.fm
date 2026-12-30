// The web and iOS clients are two UIs over one core: core shares data and logic, not which things a screen lets you do.
// Since the svelte move they drifted (album links, the now playing ⋯ menu, block, delete account, the track page,
// search) and nobody noticed. Every testid either client renders has to be on both, or listed below with a reason,
// so a feature added to one client stops and asks about the other. Name the same thing the same on both.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

// Things people can see or do on one client only, on purpose.
const webOnly = new Map([
  ['home-featured', 'artist of the week; iOS home has not had it since November'],
  ['home-atlas', 'the atlas is a desktop-sized map; iOS has no atlas yet'],
  ['home-radio', 'radio rail on web home; iOS reaches radio from the queue'],
  ['home-tag-match', 'web home shows a "matches all tags" section; iOS filters the feed in place'],
  ['home-tag-group', 'web home groups tag hits by which tags matched; iOS filters the feed in place'],
  ['queue-panel', 'the desktop side queue; phones open the queue as its own page'],
  ['radio-embed', 'embeds are web pages other sites frame'],
  ['track-embed', 'embeds are web pages other sites frame'],
  ['catalog-embed', 'embeds are web pages other sites frame'],
  ['embed-bar', 'the player inside an album or playlist embed'],
  ['embed-closed', 'the way in, inside an embed whose album or playlist is closed'],
  ['jam-elsewhere', 'the player’s bar for a jam on another device; the iPhone one is built (branch jam-iphone-half) and ships with the release after 1.0.2'],
  ['load-more', 'web pages a list with a load more row; iOS lists page as they scroll'],
  ['pull-refresh', 'the web pull-to-refresh shim; iOS lists use the native refresh control'],
  ['now-playing-details', 'web player layout hook (the scrolling column)'],
  ['now-playing-header', 'web player layout hook (the header people pull to dismiss)'],
  ['now-playing-meta', 'plays line under the title in the web sheet; iOS shows plays in now-playing-facts'],
]);

const iosOnly = new Map([
  ['sleep-timer', 'sleep timer is an iOS app feature (decided 12-14)'],
  ['sleep-slider', 'part of the iOS sleep timer'],
  ['coachmark', 'one-time hint for the iOS swipe-down gesture'],
  ['home-feed', 'iOS home list hook; web home is a page, not one list'],
  ['home-feed-footer', 'iOS home list spacer'],
  ['home-artists', 'iOS home artists shelf; web shows artists in the home rail cards'],
  ['home-chart-track', 'iOS home chart cards; web home chart rows have no testid'],
  ['home-tags-divider', 'iOS tag bar divider between picked and other tags'],
  ['hero-play', 'iOS hero play pill; web heroes use PlayButton, checked by check-play-controls'],
  ['like-heart', 'iOS like animation'],
  ['like-ring', 'iOS like animation'],
  ['track-like-controls', 'iOS like + count controls; web likes are checked by check-like-state'],
  ['mini-player-scrub', 'iOS mini player lip scrubber; web dock has a full scrub bar'],
  ['now-playing-about', 'iOS now playing section hook'],
  ['now-playing-flight-art', 'iOS open/close flight animation'],
  ['now-playing-flight-title', 'iOS open/close flight animation'],
  ['now-playing-flights', 'iOS open/close flight animation'],
  ['now-playing-live-progress', 'iOS live station progress bar'],
  ['now-playing-scroll', 'iOS now playing scroller'],
  ['now-playing-time', 'iOS scrubber times'],
  ['now-playing-sign-in', 'iOS sign-in prompt in a blocked now playing; web routes to the login page'],
  ['search-results', 'iOS search results hook'],
  ['toasts', 'iOS toast region'],
]);

// The same thing, named differently on each client before this check existed: [web, iOS].
const aliases = [
  ['following-latest', 'following-track'],
];

function filesIn(directory, pattern) {
  return readdirSync(path.join(root, directory), { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : filesIn(file, pattern);
    return pattern.test(entry.name) ? [file] : [];
  });
}

function ids(directories, pattern, expression) {
  const found = new Map();
  for (const file of directories.flatMap(directory => filesIn(directory, pattern))) {
    for (const match of readFileSync(path.join(root, file), 'utf8').matchAll(expression)) {
      if (!found.has(match[1])) found.set(match[1], file);
    }
  }
  return found;
}

const web = ids(['apps/web/src'], /\.(svelte|ts)$/, /data-testid="([a-z0-9-]+)"/g);
// testID="x", testID={'x'}, a `testID = 'x'` default, or `testID: 'x'`
const ios = ids(['apps/ios/src', 'apps/ios/app'], /\.tsx?$/, /testID(?:=\{?|\s*[=:]\s*)["']([a-z0-9-]+)["']/g);

const failures = [];
const aliasedWeb = new Set(aliases.map(([w]) => w));
const aliasedIos = new Set(aliases.map(([, i]) => i));

for (const [id, file] of web) {
  if (ios.has(id) || webOnly.has(id) || aliasedWeb.has(id)) continue;
  failures.push(`${file}: "${id}" is on web only. build it on iOS too, or add it to webOnly in scripts/check-parity.mjs with why`);
}
for (const [id, file] of ios) {
  if (web.has(id) || iosOnly.has(id) || aliasedIos.has(id)) continue;
  failures.push(`${file}: "${id}" is on iOS only. build it on web too, or add it to iosOnly in scripts/check-parity.mjs with why`);
}
for (const [id] of webOnly) {
  if (!web.has(id)) failures.push(`webOnly lists "${id}", which web no longer renders; drop it`);
  else if (ios.has(id)) failures.push(`webOnly lists "${id}", which iOS renders now; drop it`);
}
for (const [id] of iosOnly) {
  if (!ios.has(id)) failures.push(`iosOnly lists "${id}", which iOS no longer renders; drop it`);
  else if (web.has(id)) failures.push(`iosOnly lists "${id}", which web renders now; drop it`);
}
for (const [w, i] of aliases) {
  if (!web.has(w) || !ios.has(i)) failures.push(`alias ${w} (web) / ${i} (iOS): one side is gone; drop the alias or rename to match`);
}

if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log(`web and iOS match: ${[...web.keys()].filter(id => ios.has(id)).length} shared, ${webOnly.size + iosOnly.size} one-sided on purpose`);
