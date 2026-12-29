import assert from 'node:assert/strict';
import test from 'node:test';
import { FACE_NAME, faceSpots } from '../src/jam-faces.ts';

test('faces stay in the room, clear of each other, however many there are', () => {
  for (const [width, height] of [[374, 520], [1100, 560], [374, 260]]) for (let all = 1; all <= 51; all++) {
    const { size, spots } = faceSpots(all, width, height);
    assert.equal(spots.length, all);
    assert.ok(size > 0, `${all} in ${width}x${height}`);
    for (const { x, y } of spots) {
      assert.ok(x - size / 2 >= -0.5 && x + size / 2 <= width + 0.5, `${all} fit across`);
      assert.ok(y - (size + FACE_NAME) / 2 >= -0.5 && y + (size + FACE_NAME) / 2 <= height + 0.5, `${all} fit down`);
    }
    spots.forEach((a, at) => spots.slice(at + 1).forEach(b => assert.ok(Math.abs(a.x - b.x) >= size || Math.abs(a.y - b.y) >= size + FACE_NAME, `${all} apart`)));
  }
});

test('seven people stand three over four', () => {
  const { spots } = faceSpots(7, 1100, 560);
  assert.deepEqual([...new Set(spots.map(spot => spot.y))].map(y => spots.filter(spot => spot.y === y).length), [3, 4]);
});
