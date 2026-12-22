import assert from 'node:assert/strict';
import test from 'node:test';
import { nameField } from '../src/profile-name.ts';

test('starts with the name listeners see, without a change to save', () => {
	assert.deepEqual(nameField({ stored: 'Blue Cat', shown: 'Fred', bluesky: 'Fred', handle: 'fpst.uk' }), { value: 'Blue Cat', fallback: 'Fred', edit: undefined, over: 0 });
	assert.equal(nameField({ shown: 'Blue Cat', bluesky: 'Fred', handle: 'fpst.uk' }).value, 'Blue Cat');
	assert.equal(nameField({ bluesky: 'Fred', handle: 'fpst.uk' }).value, 'Fred');
});

test('an account with no name starts empty, over its handle', () => {
	assert.deepEqual(nameField({ shown: 'fpst.uk', handle: 'fpst.uk' }), { value: '', fallback: 'fpst.uk', edit: undefined, over: 0 });
	assert.equal(nameField({ shown: 'did:plc:a', handle: 'fpst.uk' }).value, '');
});

test('a new name is saved trimmed; the same name is not a change', () => {
	assert.equal(nameField({ typed: '  Blue Cat ', shown: 'Fred', handle: 'fpst.uk' }).edit, 'Blue Cat');
	assert.equal(nameField({ typed: 'Fred ', shown: 'Fred', handle: 'fpst.uk' }).edit, undefined);
});

test('emptying the field drops a saved name and is no change without one', () => {
	assert.equal(nameField({ typed: ' ', stored: 'Blue Cat', bluesky: 'Fred', handle: 'fpst.uk' }).edit, '');
	const unsaved = nameField({ typed: '', shown: 'Fred', bluesky: 'Fred', handle: 'fpst.uk' });
	assert.equal(unsaved.edit, undefined);
	assert.equal(unsaved.fallback, 'Fred');
});

test('emoji are saved whole', () => {
	assert.equal(nameField({ typed: '☘︎ Jonesy 🏳️‍🌈', handle: 'a' }).edit, '☘︎ Jonesy 🏳️‍🌈');
	assert.equal(nameField({ typed: '\u200b', stored: 'x', handle: 'a' }).edit, '');
});

test('counts whole characters over the limit', () => {
	assert.equal(nameField({ typed: '🏳️‍🌈'.repeat(64), handle: 'a' }).over, 0);
	assert.equal(nameField({ typed: 'x'.repeat(66), handle: 'a' }).over, 2);
});
