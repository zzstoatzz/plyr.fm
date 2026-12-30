import assert from 'node:assert/strict';
import test from 'node:test';
import { arrange, autoscrollVelocity, dragTarget, moveItem } from '../src/behaviors/reorder.ts';

const rows = [0, 60, 120, 180].map(top => ({ top, height: 60 }));

test('a drag lands once the lifted row passes a neighbour’s middle', () => {
  assert.deepEqual(dragTarget(rows, 0, 29), { offset: 29, to: 0 });
  assert.deepEqual(dragTarget(rows, 0, 60), { offset: 60, to: 1 });
  assert.deepEqual(dragTarget(rows, 3, -120), { offset: -120, to: 1 });
});

test('a drag is clamped to the list', () => {
  assert.deepEqual(dragTarget(rows, 1, -500), { offset: -72, to: 0 });
  assert.deepEqual(dragTarget(rows, 1, 500), { offset: 132, to: 3 });
  // a little give past the end, growing with the pull
  assert.equal(dragTarget(rows, 1, 140).offset, 125);
});

test('rows between the origin and target make room for the lifted row', () => {
  assert.deepEqual(arrange(rows, 0, 2), { shifts: [120, -60, -60, 0], labels: [], label: 0, landing: 120 });
  assert.deepEqual(arrange(rows, 3, 1), { shifts: [0, 60, 60, -120], labels: [], label: 0, landing: 60 });
  assert.deepEqual(arrange(rows, 2, 2).shifts, [0, 0, 0, 0]);
});

// up next: rows 0 and 1; a 40px "keep playing" label; keep playing: rows 2, 3 and 4
const sectioned = [0, 60, 160, 220, 280].map(top => ({ top, height: 60 }));
const split = { at: 2 };

test('a row from up next stays in up next, drawn no lower than its last place', () => {
  assert.deepEqual(dragTarget(sectioned, 0, 400, split), { offset: 72, to: 1 });
});

test('a keep playing row joins up next only once it passes the label', () => {
  // over the first keep playing row but still under the label: second in keep playing
  assert.equal(dragTarget(sectioned, 4, -110, split).to, 3);
  assert.equal(dragTarget(sectioned, 4, -150, split).to, 3);
  // past the middle of the label: last in up next
  assert.equal(dragTarget(sectioned, 4, -175, split).to, 2);
  assert.equal(dragTarget(sectioned, 4, -260, split).to, 1);
});

test('a keep playing row that joins up next moves the label down with the rows it passes', () => {
  // lands as the last of up next: where the label was, and the label moves down one row
  assert.deepEqual(arrange(sectioned, 4, 2, split), { shifts: [0, 0, 60, 60, -160], labels: [60], label: 60, landing: 120 });
  // the first keep playing row moved to the top of up next
  assert.deepEqual(arrange(sectioned, 2, 0, split), { shifts: [60, 60, -160, 0, 0], labels: [60], label: 60, landing: 0 });
});

test('a move inside one section leaves the label alone', () => {
  assert.deepEqual(arrange(sectioned, 4, 3, split), { shifts: [0, 0, 0, 60, -60], labels: [0], label: 0, landing: 220 });
  assert.deepEqual(arrange(sectioned, 0, 1, split), { shifts: [60, -60, 0, 0, 0], labels: [0], label: 0, landing: 60 });
});

test('with nothing in up next, the label sits above the first row', () => {
  const tail = [40, 100, 160].map(top => ({ top, height: 60 }));
  assert.deepEqual(arrange(tail, 2, 0, { at: 0, top: 0 }), { shifts: [60, 60, -160], labels: [60], label: 60, landing: 0 });
});

// your songs: row 0; album A: rows 1, 2 and 3; album B: row 4; latest tracks: rows 5 and 6. every heading is 40px
const pieces = [40, 140, 200, 260, 360, 460, 520].map(top => ({ top, height: 60 }));
const names = [{ at: 0, top: 0 }, { at: 1 }, { at: 4 }, { at: 5, wall: true }];

test('a row dragged within its album stays under the album’s name', () => {
  assert.equal(dragTarget(pieces, 3, -120, names).to, 1);
  assert.deepEqual(arrange(pieces, 3, 1, names), { shifts: [0, 60, 60, -120, 0, 0, 0], labels: [0, 0, 0, 0], label: 0, landing: 140 });
});

test('a row dragged over another album’s name goes above it, and every name keeps its rows', () => {
  // over album B's row but not its name yet
  assert.equal(dragTarget(pieces, 5, -110, names).to, 5);
  assert.equal(dragTarget(pieces, 5, -150, names).to, 4);
  assert.deepEqual(arrange(pieces, 5, 4, names), { shifts: [0, 0, 0, 0, 60, -140, 0], labels: [0, 0, 60, 60], label: 60, landing: 320 });
  // from the middle of album A to the very top
  assert.deepEqual(arrange(pieces, 2, 0, names), { shifts: [60, 60, -200, 0, 0, 0, 0], labels: [60, 60, 0, 0], label: 0, landing: 0 });
  // down into another album: A's name closes up over what is left of it
  assert.deepEqual(arrange(pieces, 1, 4, names), { shifts: [0, 220, -60, -60, -60, 0, 0], labels: [0, 0, -60, 0], label: 0, landing: 360 });
});

test('the only row of an album leaves its name behind until it lands', () => {
  assert.deepEqual(arrange(pieces, 4, 0, names), { shifts: [60, 60, 60, 60, -360, 0, 0], labels: [60, 60, 60, 0], label: 0, landing: 0 });
  assert.equal(dragTarget(pieces, 0, 900, names).to, 4, 'a pick stops at the last of the picks');
});

test('autoscroll speeds up toward the edges and caps', () => {
  assert.equal(autoscrollVelocity(300, 0, 600), 0);
  assert.equal(autoscrollVelocity(36, 0, 600), -5);
  assert.equal(autoscrollVelocity(584, 0, 600), 10);
  assert.equal(autoscrollVelocity(-200, 0, 600), -14);
});

test('the last slot is reachable without dragging to the exact edge', () => {
  const gapped = [0, 66].map(top => ({ top, height: 66 }));
  assert.equal(dragTarget(gapped, 0, 70).to, 1);
  assert.equal(dragTarget(gapped, 0, 200).offset, 78);
  assert.equal(dragTarget(gapped, 1, -70).to, 0);
});

test('moveItem lands the dragged item at the drop index', () => {
  assert.deepEqual(moveItem(['a', 'b', 'c', 'd'], 1, 3), ['a', 'c', 'd', 'b']);
  assert.deepEqual(moveItem(['a', 'b', 'c', 'd'], 3, 0), ['d', 'a', 'b', 'c']);
  assert.deepEqual(moveItem(['a', 'b'], 1, 1), ['a', 'b']);
  const list = ['a', 'b'];
  moveItem(list, 0, 1);
  assert.deepEqual(list, ['a', 'b']);
});
