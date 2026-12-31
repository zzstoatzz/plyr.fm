import assert from 'node:assert/strict';
import test from 'node:test';
import { centeredTitle } from '../src/centered-title.ts';

test('a header title sits in the middle of the screen, whatever is beside it', () => {
  // one button on the left and two on the right, as in now playing
  const header = 402, x = 64, width = 402 - 64 - 108, title = 76;
  assert.equal(x + width / 2 + centeredTitle({ header, x, width, title }), header / 2);
});

test('a title too long for the middle stays clear of the buttons', () => {
  const at = { header: 402, x: 64, width: 150, title: 140 };
  assert.equal(centeredTitle(at), 5);
  assert.equal(centeredTitle({ ...at, title: 150 }), 0);
});
