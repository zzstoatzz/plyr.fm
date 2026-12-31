import assert from 'node:assert/strict';
import test from 'node:test';
import { rampFor, roomFor, textSize } from '../src/text-size.ts';

test('nothing changes up to the largest ordinary text size', () => {
  for (const fontScale of [0.823, 1, 1.118, 1.235, 1.353]) {
    const { large, grow } = textSize(fontScale, 1);
    assert.equal(large, false);
    assert.equal(grow(44), 44);
  }
});

test('icons and covers grow with accessibility text, up to a limit', () => {
  const { large, grow } = textSize(3.571, 1);
  assert.equal(large, true);
  assert.equal(grow(20), 32);
  assert.equal(grow(13, 2.4), 31);
});

test('the app\'s own text size counts too', () => {
  assert.equal(textSize(1.353, 1.25).large, true);
});

test('headings grow on a gentler curve than body text', () => {
  assert.deepEqual([12, 15, 19, 20, 28].map(rampFor), ['body', 'body', 'body', 'title3', 'title1']);
});

test('a one-line title gets three lines, loose lines close up and tight ones stay', () => {
  assert.deepEqual(roomFor({ fontSize: 15, lineHeight: 22, lines: 1 }), { lines: 3, lineHeight: 18 });
  assert.equal(roomFor({ fontSize: 30, lineHeight: 34 }).lineHeight, 34);
  assert.deepEqual(roomFor({}), { lines: undefined, lineHeight: undefined });
});
