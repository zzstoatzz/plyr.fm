// A caught error's own message is written for developers: a PDS's error name, a service's log line, a browser's
// "Failed to fetch". Screens show sayFailure()/plainMessage() from packages/core/src/plain-error.ts, which pass only
// PlainError messages (copy written for people) and give plain words for PDS, storage and network failures.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

// Lines that read a raw message for telemetry or to recognize one, never to show it.
const allowed = new Map([
  ['apps/web/src/lib/stale-build.ts', 'recognizes a stale-chunk import failure to reload'],
  ['apps/ios/src/playback.tsx', 'playback trail and problem reports, not shown'],
  ['packages/core/src/personal-queue.ts', 'playback trail, not shown'],
  ['packages/core/src/plain-error.ts', 'the one place that decides what is shown'],
]);

function filesIn(directory) {
  return readdirSync(path.join(root, directory), { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : filesIn(file);
    return /\.(svelte|tsx?)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [file] : [];
  });
}

const failures = [];
for (const file of ['apps/web/src', 'apps/ios/src', 'apps/ios/app', 'packages/core/src'].flatMap(filesIn)) {
  if (allowed.has(file)) continue;
  readFileSync(path.join(root, file), 'utf8').split('\n').forEach((line, index) => {
    if (!/instanceof Error\b/.test(line) || !/\.message\b/.test(line)) return;
    if (/\.message\s*(===|!==)|\.test\(\w+\.message\)/.test(line)) return;
    failures.push(`${file}:${index + 1}: shows a caught error's own message; use sayFailure(failure, 'fallback') from @plyr/next-core/plain-error, and throw PlainError for copy written for people`);
  });
}

if (failures.length) {
  console.error(failures.join('\n'));
  process.exitCode = 1;
} else console.log('no raw error messages on screen');
