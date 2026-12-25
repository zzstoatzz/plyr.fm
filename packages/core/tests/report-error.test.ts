import assert from 'node:assert/strict';
import test from 'node:test';
import { reportError } from '../src/report-error.ts';

test('where there is no reportError, an error is logged and never thrown', async t => {
	const { queueMicrotask, reportError: native } = globalThis;
	const logged = t.mock.method(console, 'error', () => {});
	const thrown = t.mock.fn();
	Object.assign(globalThis, { queueMicrotask: thrown, reportError: undefined });
	const error = new Error('couldn’t bring over a track');
	try { reportError(error); } finally { Object.assign(globalThis, { queueMicrotask, reportError: native }); }
	assert.deepEqual(logged.mock.calls.map(call => call.arguments), [[error]]);
	assert.equal(thrown.mock.callCount(), 0);
});
