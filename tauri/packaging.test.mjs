import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import test from 'node:test';

test('keep the signed desktop identity separate from the ad hoc previews', () => {
    const config = JSON.parse(readFileSync(new URL('tauri.conf.json', import.meta.url)));
    assert.equal(config.productName, 'plyr.fm');
    assert.equal(config.identifier, 'fm.plyr.desktop');
});

test('refuse ad hoc signing before building or changing the staged app', () => {
    const result = spawnSync('./package.sh', [], {
        cwd: import.meta.dirname,
        encoding: 'utf8',
        env: {...process.env, PLYR_SIGNING_IDENTITY: '-'}
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Developer ID Application/);
});
