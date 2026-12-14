import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { TOAST_DURATION, toastStore } from '../src/toast-store.ts';

test('toasts read the same on web and iOS: newest first, three at most, house style', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const toast = toastStore<never>(0);
    for (const message of ['one.', 'two', 'three', 'four']) toast.add(message);
    assert.deepEqual(toast.snapshot().map(item => item.message), ['four', 'three', 'two']);
    toast.error('could not save that. try again.');
    assert.equal(toast.snapshot()[0].message, 'could not save that. try again');
    assert.equal(toast.add('working…'), toast.snapshot()[0].id);
    assert.equal(toast.snapshot()[0].message, 'working…');
  } finally { mock.timers.reset(); }
});

test('each kind stays its own time, and 0 stays until the flow ends it', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const toast = toastStore<never>(0);
    toast.success('saved');
    toast.error('could not save');
    const progress = toast.add('preparing download…', 'info', 0);
    mock.timers.tick(TOAST_DURATION.success);
    assert.deepEqual(toast.snapshot().map(item => item.message), ['preparing download…', 'could not save']);
    mock.timers.tick(TOAST_DURATION.error);
    assert.deepEqual(toast.snapshot().map(item => item.message), ['preparing download…']);
    mock.timers.tick(600_000);
    toast.update(progress, 'download ready', 'success', TOAST_DURATION.success);
    assert.equal(toast.snapshot()[0].type, 'success');
    mock.timers.tick(TOAST_DURATION.success);
    assert.equal(toast.snapshot().length, 0);
  } finally { mock.timers.reset(); }
});

test('one toast per flow: a key replaces the live one instead of stacking', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const toast = toastStore<never>(600);
    const first = toast.add('liked a', 'success', 3000, undefined, 'like');
    assert.equal(toast.add('unliked a', 'info', 3000, undefined, 'like'), first);
    assert.equal(toast.snapshot().length, 1);
    toast.dismiss(first);
    assert.equal(toast.snapshot()[0].leaving, true);
    mock.timers.tick(600);
    assert.equal(toast.snapshot().length, 0);
  } finally { mock.timers.reset(); }
});
