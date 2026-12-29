import assert from 'node:assert/strict';
import { test } from 'node:test';
import { retries } from '../src/retries.ts';

test('a failure is tried again, later each time, until the waits run out', t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	let runs = 0;
	const retry = retries(() => { runs++; retry.again(); }, [10, 20]);
	retry.again();
	t.mock.timers.tick(9);
	assert.equal(runs, 0);
	t.mock.timers.tick(1);
	assert.equal(runs, 1);
	t.mock.timers.tick(20);
	assert.equal(runs, 2);
	t.mock.timers.tick(10_000);
	assert.equal(runs, 2);
});

test('stopping drops the try that was waiting and starts the waits over', t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	let runs = 0;
	const retry = retries(() => { runs++; }, [10, 1_000]);
	retry.again();
	retry.stop();
	t.mock.timers.tick(5_000);
	assert.equal(runs, 0);
	retry.again();
	t.mock.timers.tick(10);
	assert.equal(runs, 1);
});

test('two failures in a row leave one try waiting', t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	let runs = 0;
	const retry = retries(() => { runs++; }, [10, 20]);
	retry.again();
	retry.again();
	t.mock.timers.tick(100);
	assert.equal(runs, 1);
});
