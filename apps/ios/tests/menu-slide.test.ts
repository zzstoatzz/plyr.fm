import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { createMenuSlide, type SlidePanel } from '../src/menu-slide.ts';

/** a menu at 20,100, 200 wide, with 40 tall rows, `seen` of it on screen */
function menu(names: string[], seen = names.length * 40) {
  const chosen: string[] = [], marks: string[] = [];
  let ticks = 0, offset = 0;
  const slide = createMenuSlide(() => { ticks++; });
  const most = names.length * 40 - seen;
  const panel: SlidePanel = {
    frame: () => ({ x: 20, y: 100, width: 200, height: seen }),
    scroll(dy) { const next = Math.max(0, Math.min(most, offset + dy)); if (next === offset) return false; offset = next; return true; },
  };
  const remove = names.map((name, index) => slide.add({
    frame: () => ({ x: 26, y: 100 + index * 40 - offset, width: 188, height: 40 }),
    mark: on => marks.push(`${on ? '+' : '-'}${name}`),
    choose: () => chosen.push(name),
  }));
  return { slide, panel, chosen, marks, remove, ticks: () => ticks };
}

test('sliding to a row and letting go chooses it, with one tick per row passed', () => {
  const { slide, panel, chosen, marks, ticks } = menu(['play next', 'add to queue', 'share']);
  slide.begin({ x: 100, y: 300 });
  slide.open(panel);
  slide.over({ x: 100, y: 190 });
  slide.over({ x: 100, y: 150 });
  slide.over({ x: 110, y: 145 });
  assert.equal(ticks(), 2);
  slide.lift({ x: 110, y: 145 });
  assert.deepEqual(chosen, ['add to queue']);
  assert.deepEqual(marks, ['+share', '-share', '+add to queue', '-add to queue']);
});

test('letting go where the hold began, even with a row under it, chooses nothing', () => {
  const { slide, panel, chosen } = menu(['play next', 'add to queue']);
  slide.begin({ x: 100, y: 150 });
  slide.open(panel);
  slide.over({ x: 105, y: 146 });
  slide.lift({ x: 105, y: 146 });
  assert.deepEqual(chosen, []);
});

test('letting go beside the menu, or before it is there, chooses nothing', () => {
  const { slide, panel, chosen } = menu(['play next', 'add to queue']);
  slide.begin({ x: 100, y: 300 });
  slide.lift({ x: 100, y: 150 });
  slide.open(panel);
  slide.begin({ x: 100, y: 300 });
  slide.over({ x: 100, y: 150 });
  slide.lift({ x: 10, y: 150 });
  assert.deepEqual(chosen, []);
});

test('a touch that is taken away chooses nothing, and the next hold starts over', () => {
  const { slide, panel, chosen, marks } = menu(['play next', 'add to queue']);
  slide.open(panel);
  slide.begin({ x: 100, y: 300 });
  slide.over({ x: 100, y: 150 });
  slide.lift();
  assert.deepEqual(chosen, []);
  assert.deepEqual(marks, ['+add to queue', '-add to queue']);
  slide.over({ x: 100, y: 110 });
  slide.lift({ x: 100, y: 110 });
  assert.deepEqual(chosen, []);
});

test('a row that has gone cannot be chosen', () => {
  const { slide, panel, chosen, remove } = menu(['play next', 'add to queue']);
  slide.open(panel);
  slide.begin({ x: 100, y: 300 });
  slide.over({ x: 100, y: 150 });
  remove[1]();
  slide.lift({ x: 100, y: 150 });
  assert.deepEqual(chosen, []);
});

test('at the end of a menu too tall for the screen the rows scroll under the finger, then stop', () => {
  mock.timers.enable({ apis: ['setInterval'] });
  const { slide, panel, chosen } = menu(['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'], 160);
  slide.open(panel);
  slide.begin({ x: 100, y: 300 });
  slide.over({ x: 100, y: 250 });
  mock.timers.tick(1000);
  slide.lift({ x: 100, y: 250 });
  assert.deepEqual(chosen, ['eight']);
  mock.timers.reset();
});
