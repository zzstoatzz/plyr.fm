import assert from 'node:assert/strict';
import test from 'node:test';
import { jamRoomPath, pathPart } from '../src/site-paths.ts';

test('a jam link keeps its colons, and still reads back as the same room', () => {
	assert.equal(jamRoomPath('did:plc:host', '76be51f8-2a96'), '/jam/did:plc:host~76be51f8-2a96');
	// a did:web with a port has a %3A of its own
	for (const host of ['did:plc:host', 'did:web:localhost%3A3000']) {
		const room = `${host}~key`;
		for (const path of [jamRoomPath(host, 'key'), `/jam/${encodeURIComponent(room)}`])
			assert.equal(decodeURIComponent(new URL(path, 'https://plyr.fm').pathname.slice(5)), room, path);
	}
});

test('only colons are left as they are', () => assert.equal(pathPart('did:plc:a|b/c?d#e %'), 'did:plc:a%7Cb%2Fc%3Fd%23e%20%25'));
