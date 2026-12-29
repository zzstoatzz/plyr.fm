// A track is its uri. Its cid names one version, and changes whenever the artist edits the record, so a like,
// a playlist entry or a queued track that holds a cid is a snapshot of what someone saw, not a different track.
// Reads that match on that cid lose likes, playlist entries, play state and jams on every edit. This keeps them
// out: SQL in backend may not join one table's version column to another's, and the clients may not compare
// two cids, except where the version is the point (a write's conflict check, a derived row checked against the
// record it came from).
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

const sqlAllowed = new Map([
  ['services/api/src/internal/index/track_tag_sql.zig', 'a track\'s own tags row, checked against the record it was read from'],
  ['services/api/src/internal/index/postgres_track_chart_store.zig', 'a track\'s own tags row, checked against the record it was read from'],
  ['services/api/src/internal/radio/postgres_store.zig', 'a track\'s own tags row, checked against the record it was read from'],
  ['services/api/src/internal/delivery/postgres_mirror_store.zig', 'retry bookkeeping for copying one version\'s audio'],
  ['services/api/src/internal/index/postgres_playback_store.zig', 'retry bookkeeping for copying one version\'s audio'],
  ['services/api/src/internal/index/postgres_ingest_status_store.zig', 'retry bookkeeping for copying one version\'s audio'],
]);
const clientAllowed = new Map([
  ['packages/core/src/jam-connection.ts', 'notices any change to a queued entry, to resend it'],
  ['packages/core/src/downloads/model.ts', 'refuses a download when the track changed while it was being prepared'],
  ['packages/core/src/collections/collection-order-pds.ts', 'a write\'s conflict check on the list being written'],
  ['packages/core/src/publishing/track-pds.ts', 'a write\'s conflict check on the track being written'],
  ['packages/core/src/publishing/private-music.ts', 'a write\'s conflict check on the only-you track being written'],
  ['apps/web/src/lib/ListDetail.svelte', 'waits for the list you just wrote to be indexed'],
  ['apps/ios/src/collections/use-collection-order.ts', 'waits for the list you just wrote to be indexed'],
  ['apps/ios/src/profile/ProfileEditor.tsx', 'a profile draft, reset when your own profile record changes'],
]);

// one table's version column against another's, in SQL text
const versionJoin = /\b[a-z_]+\.(?:record_cid|subject_cid|track_cid|observed_record_cid)\s*(?:=|<>|IS (?:NOT )?DISTINCT FROM)\s*[a-z_]+\.(?:record_cid|subject_cid|track_cid|observed_record_cid)\b/;
// two cids compared in TypeScript or Svelte
const cidCompare = /\.cid\s*[!=]==?\s*[\w.]*\bcid\b|\bcid\s*[!=]==?\s*[\w.]*\.cid\b/;

function filesIn(directory, pattern) {
  return readdirSync(path.join(root, directory), { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return filesIn(file, pattern);
    return pattern.test(entry.name) ? [file] : [];
  });
}

const failures = [];
for (const file of filesIn('services/api/src', /\.zig$/)) {
  if (sqlAllowed.has(file)) continue;
  const lines = readFileSync(path.join(root, file), 'utf8').split('\n');
  lines.forEach((line, index) => {
    if (versionJoin.test(line)) failures.push(`${file}:${index + 1}: matches a track by version; match by uri (the cid is a snapshot of one edit)`);
  });
}
for (const file of [...filesIn('packages/core/src', /\.ts$/), ...filesIn('apps/web/src', /\.(svelte|ts)$/), ...filesIn('apps/ios/src', /\.tsx?$/)]) {
  if (clientAllowed.has(file)) continue;
  const lines = readFileSync(path.join(root, file), 'utf8').split('\n');
  lines.forEach((line, index) => {
    if (cidCompare.test(line)) failures.push(`${file}:${index + 1}: compares two cids; the same track is the same uri (the cid is a snapshot of one edit)`);
  });
}
if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log('track identity: tracks are matched by uri, not by the version an edit replaces');
