import assert from 'node:assert/strict';
import test from 'node:test';
import { jamPosition } from '../src/jam-connection.ts';
import { slowQueue, song, turn } from './fixtures/slow-queue.ts';

// What a listener sees between a press and the account queue's answer, when that answer is slow, old, or lost.

const tracks = () => [song('one', 200), song('two', 100), song('three', 300), song('four', 250)];
type Tab = ReturnType<typeof slowQueue>;
function check(name: string, options: Parameters<typeof slowQueue>[1], body: (tab: Tab) => Promise<void>) {
  test(name, async () => {
    const tab = slowQueue(tracks(), options);
    try { await tab.start(); if (options?.positionMs) tab.hear(options.positionMs / 1000); tab.seeks.length = 0; tab.loads.length = 0; await body(tab); }
    finally { tab.stop(); }
  });
}
function drag(tab: Tab, seconds: number) { tab.drag(seconds); }
function shows(tab: Tab, title: string, position: number, playing: boolean) {
  const screen = tab.screen();
  assert.deepEqual([screen.title, screen.position, screen.playing], [title, position, playing]);
}
const edits = () => new Promise(resolve => setTimeout(resolve, 80));

check('next pressed twice before the first answer skips two tracks', { positionMs: 90_000 }, async tab => {
  void tab.model.next(); await turn();
  shows(tab, 'two', 0, true);
  void tab.model.next(); await turn();
  shows(tab, 'three', 0, true);
  await tab.settle();
  shows(tab, 'three', 0, true);
  assert.deepEqual(tab.errors, []);
});

check('the last of two quick picks wins, whichever answer comes first', { positionMs: 90_000 }, async tab => {
  tab.model.select(1); await turn();
  tab.model.select(3); await turn();
  await tab.answer(1);
  shows(tab, 'four', 0, true);
  await tab.settle();
  shows(tab, 'four', 0, true);
  assert.deepEqual(tab.loads, ['two', 'four'], 'each once');
  assert.equal(tab.remote().queue[tab.remote().index].key, 'four');
});

check('skipping while paused opens the next track at its beginning, still paused', { positionMs: 90_000, playing: false }, async tab => {
  void tab.model.next(); await turn();
  shows(tab, 'two', 0, false);
  await tab.settle();
  shows(tab, 'two', 0, false);
});

check('two quick skips while paused stay paused', { positionMs: 90_000, playing: false }, async tab => {
  void tab.model.next(); await turn();
  void tab.model.next(); await turn();
  await tab.settle();
  shows(tab, 'three', 0, false);
});

check('a report of where the sound was never pulls it back', { positionMs: 40_000 }, async tab => {
  tab.hear(20); tab.model.tick(); await turn();
  tab.hear(24);
  await tab.settle();
  assert.deepEqual([tab.seeks, tab.target.position()], [[], 24]);
});

check('a seek made on another device moves the sound here', { positionMs: 40_000 }, async tab => {
  tab.model.tick(); await turn(); await tab.settle();
  tab.elsewhere({ positionMs: 90_000 });
  await tab.settle();
  assert.equal(Math.round(tab.target.position()), 90);
});

check('a pause then a skip, before the pause is answered, stays paused', { positionMs: 90_000 }, async tab => {
  tab.target.pause(); tab.model.command({ action: 'pause' }); void tab.model.next(); await turn();
  await tab.settle();
  shows(tab, 'two', 0, false);
  assert.equal(tab.remote().playing, false);
});

check('play then a skip, before the play is answered, plays', { positionMs: 90_000, playing: false }, async tab => {
  tab.model.command({ action: 'play' }); void tab.model.next(); await turn();
  await tab.settle();
  shows(tab, 'two', 0, true);
});

check('a pause pressed before a pick is answered holds', { positionMs: 90_000 }, async tab => {
  tab.model.select(2); await turn();
  tab.target.pause(); tab.model.command({ action: 'pause' }); await turn();
  await tab.settle();
  shows(tab, 'three', 0, false);
  assert.equal(tab.remote().playing, false);
});

check('a track removed before a pick is answered leaves the list at once', {}, async tab => {
  tab.model.select(1); await turn();
  tab.model.remove(2); await turn();
  const listed = () => tab.model.getSnapshot().state.entries.map(entry => entry.key);
  assert.deepEqual(listed(), ['one', 'two', 'four']);
  await tab.settle(); await edits(); await tab.settle();
  assert.deepEqual(listed(), ['one', 'two', 'four']);
  shows(tab, 'two', 0, true);
});

check('the scrubber stays where it was last dragged while older answers arrive', { positionMs: 10_000 }, async tab => {
  drag(tab, 60); await turn();
  drag(tab, 150); await turn();
  await tab.answer(2);
  shows(tab, 'one', 150, true);
  await tab.settle();
  shows(tab, 'one', 150, true);
  assert.deepEqual(tab.seeks, [], 'the sound is never pulled back');
});

check('a report from before a drag does not pull the sound back', { positionMs: 10_000 }, async tab => {
  tab.elsewhere({ positionMs: 12_000 });
  drag(tab, 150); await turn();
  await tab.answer(1);
  shows(tab, 'one', 150, true);
  await tab.settle();
  assert.deepEqual(tab.seeks, []);
});

for (const [name, press] of Object.entries({
  'a song just started': tab => { tab.model.play(song('new', 200)); },
  'a skip': tab => { void tab.model.next(); },
  'there and back between two tracks': tab => { tab.model.select(1); tab.model.select(3); tab.model.select(1); },
} satisfies Record<string, (tab: Tab) => void>)) check(`a drag before the queue answers is where it plays from: ${name}`, { positionMs: 10_000 }, async tab => {
  press(tab); await turn();
  tab.drag(77); await turn();
  await tab.settle();
  assert.deepEqual([tab.screen().position, tab.target.position(), tab.target.playing()], [77, 77, true]);
  assert.ok(Math.abs(jamPosition(tab.remote(), Date.now()) / 1000 - 77) < 2);
});

check('a skip made here while the queue is away: the bar follows the sound, not where the other device had it', { output: 'phone', playing: false, positionMs: 40_000 }, async tab => {
  tab.drop(); await turn();
  tab.model.transfer(); await turn();
  tab.model.select(1); await turn();
  tab.hear(5);
  shows(tab, 'two', 5, true);
  tab.drag(77); await turn();
  shows(tab, 'two', 77, true);
  await tab.reconnect(); await tab.settle();
  shows(tab, 'two', 77, true);
  assert.equal(tab.target.position(), 77);
});

check('a skip on another device while this one hands over what it played stays with that device', { positionMs: 40_000 }, async tab => {
  tab.drop(); await turn();
  tab.model.select(1); await turn();
  tab.hear(30);
  await tab.reconnect();
  await tab.answer(1);
  const { queue, occurrence } = tab.remote();
  tab.elsewhere({ index: 3, occurrence: occurrence + 1, positionMs: 0 });
  await tab.settle();
  assert.equal(tab.remote().queue[tab.remote().index].key, queue[3].key);
  shows(tab, 'four', 0, true);
});

check('play pressed on a paused track sounds at once, before the queue answers', { positionMs: 40_000, playing: false }, async tab => {
  tab.model.command({ action: 'play' }); await turn();
  shows(tab, 'one', 40, true);
  assert.equal(tab.model.getSnapshot().waiting, false, 'nothing left to load');
  await tab.settle();
  shows(tab, 'one', 40, true);
  assert.equal(tab.remote().playing, true);
});

check('a track that ends while older answers are on their way does not start over', { positionMs: 190_000 }, async tab => {
  tab.hear(195); tab.model.tick(); await turn();
  tab.target.pause(); tab.model.command({ action: 'pause' }); tab.model.command({ action: 'play' }); await turn();
  tab.hear(200); tab.target.pause(); // the end: the player stops by itself
  let again = 0;
  const { play } = tab.target;
  tab.target.play = () => { if (tab.model.getSnapshot().state.index === 0) again++; play(); };
  void tab.model.next(false); await turn();
  await tab.settle();
  assert.equal(again, 0, 'the finished track stays finished');
  shows(tab, 'two', 0, true);
});

check('a pick whose place in the queue moved before the connection dropped still plays', { positionMs: 190_000 }, async tab => {
  void tab.model.next(false); await turn();
  tab.model.play(song('new', 200)); await turn();
  tab.model.select(tab.model.getSnapshot().state.entries.findIndex(entry => entry.track.metadata.title === 'four')); await turn();
  await tab.answer(3); tab.drop(); await turn();
  assert.equal(tab.screen().title, 'four');
  await tab.reconnect(); await tab.settle();
  shows(tab, 'four', 0, true);
  assert.equal(tab.remote().queue[tab.remote().index].key, 'four');
});

check('play pressed here just as the phone takes over stops here again', { positionMs: 40_000, playing: false }, async tab => {
  tab.elsewhere({ playing: true }, { output: { clientId: 'phone', connectionId: 'phone-1' } });
  tab.model.command({ action: 'play' }); await turn();
  await tab.settle();
  assert.equal(tab.target.playing(), tab.mineIs(tab.remote().personal!.output?.clientId) && tab.remote().playing);
});

check('a pick paused before the queue answers waits at its beginning, however long the answer took', { positionMs: 90_000 }, async tab => {
  tab.model.select(2); await turn();
  tab.target.pause(); tab.model.command({ action: 'pause' });
  await new Promise(resolve => setTimeout(resolve, 900));
  await tab.settle();
  shows(tab, 'three', 0, false);
  assert.equal(tab.remote().positionMs, 0);
  tab.model.command({ action: 'play' }); await turn(); await tab.settle();
  shows(tab, 'three', 0, true);
});

check('a play waiting behind slow answers is no failure', { positionMs: 40_000 }, async tab => {
  const { setTimeout: real } = globalThis;
  globalThis.setTimeout = ((run: () => void, wait?: number) => real(run, wait === 10_000 ? 5 : wait)) as typeof setTimeout;
  try {
    tab.model.tick(); tab.target.pause(); tab.model.command({ action: 'pause' }); tab.model.command({ action: 'play' });
    await new Promise(resolve => real(resolve, 40));
    assert.deepEqual(tab.errors, []);
    await tab.settle();
    shows(tab, 'one', 40, true);
    assert.deepEqual(tab.errors, []);
  } finally { globalThis.setTimeout = real; }
});

check('play pressed right after pause is not undone by the answer to the pause', { positionMs: 40_000 }, async tab => {
  tab.model.tick();
  tab.target.pause(); tab.model.command({ action: 'pause' }); await turn();
  tab.model.command({ action: 'play' }); await turn();
  await tab.answer(2);
  assert.equal(tab.target.playing(), true);
  let stopped = 0;
  const { pause } = tab.target;
  tab.target.pause = () => { stopped++; pause(); };
  await tab.settle();
  assert.equal(stopped, 0, 'the sound goes on');
  shows(tab, 'one', 40, true);
  assert.equal(tab.remote().playing, true);
});

for (const back of ['the queue took the press', 'the queue never got it']) check(`play on a paused track whose answer never comes keeps playing: ${back}`, { positionMs: 40_000, playing: false }, async tab => {
  const before = structuredClone(tab.remote());
  tab.model.command({ action: 'play' }); await turn();
  if (back !== 'the queue took the press') tab.elsewhere(before);
  tab.drop(); await turn();
  shows(tab, 'one', 40, true);
  tab.hear(52);
  await tab.reconnect(); await tab.settle();
  shows(tab, 'one', 52, true);
  assert.deepEqual([tab.errors, tab.loads, tab.remote().playing, tab.model.getSnapshot().waiting], [[], [], true, false]);
  assert.equal(Math.round(tab.remote().positionMs / 1000), 52);
});

check('next and previous back and forth, with no answer from the queue, play what was pressed last', { index: 1, positionMs: 40_000 }, async tab => {
  const loaded = tab.holdAudio();
  for (const at of [2, 1, 2, 1, 2]) { tab.model.select(at); await turn(2); }
  await loaded();
  shows(tab, 'three', 0, true);
  tab.model.command({ action: 'pause' }); tab.model.command({ action: 'play' }); await turn();
  shows(tab, 'three', 0, true);
  tab.drop(); await turn();
  shows(tab, 'three', 0, true);
  await tab.reconnect(); await tab.settle();
  shows(tab, 'three', 0, true);
  assert.deepEqual([tab.errors, tab.remote().index, tab.remote().playing], [[], 2, true]);
});

check('a track that ends goes on to the next before the queue answers', { positionMs: 199_000 }, async tab => {
  tab.target.pause(); void tab.model.next(false); await turn();
  shows(tab, 'two', 0, true);
  await tab.settle();
  shows(tab, 'two', 0, true);
  assert.equal(tab.remote().index, 1);
});

check('a pause made while the queue takes a skip reaches it', { positionMs: 40_000 }, async tab => {
  void tab.model.next(); await turn();
  tab.target.pause(); tab.model.command({ action: 'pause' }); await turn();
  await tab.settle();
  shows(tab, 'two', 0, false);
  assert.equal(tab.remote().playing, false);
});

check('a drag made while paused and offline is kept', { positionMs: 10_000, playing: false }, async tab => {
  tab.drop(); await turn();
  drag(tab, 150); await turn();
  await tab.reconnect(); await tab.settle();
  shows(tab, 'one', 150, false);
  assert.equal(tab.remote().positionMs, 150_000);
});

for (const output of ['tab', 'phone'] as const) check(`a drag moves a song started here while the queue was away (the sound was last on the ${output})`, { output, positionMs: 50_000 }, async tab => {
  tab.drop(); await turn();
  tab.model.play(song('new', 200));
  await new Promise(resolve => setTimeout(resolve, 5_050)); // it waits this long for the queue before playing on its own
  tab.hear(86); tab.drag(77); await turn();
  shows(tab, 'new', 77, true);
  assert.equal(tab.target.position(), 77, 'the sound moved, not just the scrubber');
  await tab.reconnect(); await tab.settle();
  shows(tab, 'new', 77, true);
  assert.equal(tab.target.position(), 77);
  assert.equal(Math.round(tab.remote().positionMs / 1000), 77);
});

for (const away of [false, true]) check(`a drag made while the track is still loading is where it starts${away ? ', offline too' : ''}`, { positionMs: 50_000 }, async tab => {
  if (away) { tab.drop(); await turn(); }
  const loaded = tab.holdAudio();
  tab.model.select(2); await turn();
  tab.drag(120); await turn();
  shows(tab, 'three', 120, false);
  await tab.settle(); await loaded(); await tab.settle();
  shows(tab, 'three', 120, true);
  assert.equal(Math.round(tab.target.position()), 120);
  if (away) { await tab.reconnect(); await tab.settle(); }
  assert.equal(Math.round(tab.remote().positionMs / 1000), 120);
});

check('pause, play and next work on a song started here while the queue was away', { output: 'phone', positionMs: 50_000 }, async tab => {
  tab.drop(); await turn();
  tab.model.play(song('new', 200));
  await new Promise(resolve => setTimeout(resolve, 5_050));
  tab.model.command({ action: 'pause' });
  shows(tab, 'new', 0, false);
  tab.model.command({ action: 'play' });
  shows(tab, 'new', 0, true);
  void tab.model.next(); await turn();
  shows(tab, 'two', 0, true);
  assert.deepEqual(tab.errors, []);
  await tab.reconnect(); await tab.settle();
  shows(tab, 'two', 0, true);
});

check('a track picked offline keeps playing from where it got to once the queue is back', { positionMs: 90_000 }, async tab => {
  tab.drop(); await turn();
  tab.model.select(2); await turn();
  tab.hear(5);
  await tab.reconnect(); await tab.settle();
  shows(tab, 'three', 5, true);
  assert.deepEqual([tab.loads, tab.seeks], [['three'], []], 'the sound is not loaded again');
});

check('a track picked offline and still loading at reconnect starts at its beginning', { positionMs: 90_000 }, async tab => {
  tab.drop(); await turn();
  const loaded = tab.holdAudio();
  tab.model.select(2); await turn();
  await tab.reconnect();
  shows(tab, 'three', 0, false);
  await loaded(); await tab.settle();
  shows(tab, 'three', 0, true);
  assert.deepEqual([tab.loads, tab.seeks], [['three'], []]);
});

for (const taken of [true, false]) check(`a pick whose answer was lost with the connection still plays (${taken ? 'the queue took it' : 'the queue never got it'})`, { positionMs: 90_000 }, async tab => {
  const before = structuredClone(tab.remote());
  tab.model.select(2); await turn();
  if (!taken) tab.elsewhere(before);
  tab.drop(); await turn();
  shows(tab, 'three', 0, true);
  await tab.reconnect(); await tab.settle();
  shows(tab, 'three', 0, true);
  assert.equal(tab.remote().index, 2);
  assert.deepEqual([tab.loads, tab.errors], [['three'], []]);
});

check('a new song started offline survives the connection dropping again', { positionMs: 90_000 }, async tab => {
  tab.drop(); await turn();
  tab.model.play(song('new', 400));
  await new Promise(resolve => setTimeout(resolve, 5_050)); // it waits this long for the queue before playing on its own
  shows(tab, 'new', 0, true);
  await tab.reconnect(); tab.drop(); await turn();
  tab.hear(7);
  await tab.reconnect(); await tab.settle();
  shows(tab, 'new', 7, true);
  assert.equal(tab.remote().queue[0].key !== 'one', true);
  assert.deepEqual(tab.loads, ['new']);
});

check('skipping past a new song the queue never heard of lands on the track after it', { positionMs: 90_000 }, async tab => {
  tab.model.play(song('new', 400)); await turn();
  tab.drop(); await turn();
  void tab.model.next(); await turn();
  shows(tab, 'two', 0, true);
  await tab.reconnect(); await tab.settle();
  shows(tab, 'two', 0, true);
  assert.equal(tab.remote().queue[tab.remote().index].key, 'two');
});

for (const when of ['before', 'after']) check(`a track that ends just ${when} the connection drops is followed by the next one`, { positionMs: 200_000 }, async tab => {
  if (when === 'after') { tab.drop(); await turn(); }
  void tab.model.next(false); await turn();
  if (when === 'before') { tab.drop(); await turn(); }
  shows(tab, 'two', 0, true);
  await tab.reconnect(); await tab.settle();
  shows(tab, 'two', 0, true);
  assert.equal(tab.remote().index, 1);
});

check('coming back after another device moved on does not report the old track’s position', { positionMs: 90_000 }, async tab => {
  tab.drop(); await turn();
  tab.elsewhere({ index: 2, positionMs: 0, occurrence: tab.remote().occurrence + 1 });
  tab.hear(120);
  await tab.reconnect(); await tab.settle();
  shows(tab, 'three', 0, true);
  assert.equal(tab.remote().positionMs, 0);
});

check('repeat keeps the setting just picked while an older state arrives', {}, async tab => {
  tab.elsewhere({});
  tab.model.setRepeat('all'); await turn();
  await tab.answer(1);
  assert.equal(tab.screen().repeat, 'all');
  await tab.settle(); await edits(); await tab.settle();
  assert.equal(tab.screen().repeat, 'all');
  assert.equal(tab.remote().personal!.repeat, 'all');
});

check('repeat picked offline is kept', {}, async tab => {
  tab.drop(); await turn();
  tab.model.setRepeat('all'); await turn();
  await tab.reconnect(); await edits(); await tab.settle();
  assert.equal(tab.screen().repeat, 'all');
  assert.equal(tab.remote().personal!.repeat, 'all');
});

check('keep playing shows the new setting before the queue answers', {}, async tab => {
  tab.target.keepPlaying = true; tab.model.setKeepPlaying(true); await turn();
  assert.equal(tab.model.getSnapshot().keepPlaying, true);
  await edits(); await tab.settle();
  assert.equal(tab.model.getSnapshot().keepPlaying, true);
});

const phone = { output: 'phone', positionMs: 50_000 } as const;
check('pausing another device shows at once', phone, async tab => {
  tab.model.steer('pause'); await turn();
  shows(tab, 'one', 50, false);
  await tab.settle();
  shows(tab, 'one', 50, false);
});

check('seeking on another device shows at once', phone, async tab => {
  tab.model.command({ action: 'seek', positionMs: 150_000 }); await turn();
  shows(tab, 'one', 150, true);
  await tab.settle();
  shows(tab, 'one', 150, true);
});

check('picking a track on another device shows at once, and nothing loads here', phone, async tab => {
  tab.model.select(2); await turn();
  shows(tab, 'three', 0, true);
  await tab.settle();
  shows(tab, 'three', 0, true);
  assert.deepEqual(tab.loads, []);
});

check('bringing the sound here says so while it waits', phone, async tab => {
  tab.model.transfer(); await turn();
  assert.equal(tab.model.getSnapshot().waiting, true);
  await tab.settle();
  assert.equal(tab.model.getSnapshot().waiting, false);
  shows(tab, 'one', 50, true);
});

check('a track whose details are on their way is loading, not unavailable', { output: 'phone', known: [] }, async tab => {
  assert.equal(tab.screen().title, 'loading…');
  await tab.resolveTracks();
  assert.equal(tab.screen().title, 'one');
});

check('a track pressed here while the phone holds a paused one is this tab’s from the press', { positionMs: 40_000, playing: false, output: 'phone' }, async tab => {
  assert.equal(tab.model.getSnapshot().elsewhere?.playing, false);
  tab.model.play(song('new', 400)); await turn();
  shows(tab, 'new', 0, true);
  assert.deepEqual([tab.model.getSnapshot().elsewhere, tab.screen().waiting], [undefined, false]);
  assert.equal(tab.model.steer('pause'), false);
  tab.target.pause(); tab.model.command({ action: 'pause' });
  await tab.settle();
  shows(tab, 'new', 0, false);
  assert.equal(tab.remote().playing, false);
  assert.equal(tab.mineIs(tab.remote().personal!.output?.clientId), true);
});

check('sound asked for here shows here at once, and on the phone again if the phone takes it back', { positionMs: 40_000, output: 'phone' }, async tab => {
  tab.model.transfer(); await turn();
  assert.equal(tab.model.getSnapshot().elsewhere, undefined);
  tab.elsewhere({}, { output: { clientId: 'phone', connectionId: 'phone-1' } });
  await tab.settle();
  assert.deepEqual([tab.model.getSnapshot().elsewhere?.clientId, tab.screen().waiting], ['phone', false]);
});

test('any mix of presses, late answers and drops ends with the screen on what the queue holds', async () => {
  const mix = async (seed: number) => {
    let state = seed;
    const upTo = (count: number) => { state = (state * 1664525 + 1013904223) >>> 0; return Math.floor(state / 2 ** 32 * count); };
    const tab = slowQueue(tracks(), { output: upTo(4) ? 'tab' : 'phone', positionMs: 40_000, playing: upTo(3) > 0 });
    const { model } = tab;
    let away = false;
    let release: (() => Promise<void>) | undefined; // audio held on its way in
    let dragged: number | undefined, on: string | undefined; // where the last drag went, and the entry it was on
    const showing = () => { const { entries, index } = model.getSnapshot().state; return entries[index]?.key; };
    const presses: Record<string, () => unknown> = {
      next: () => void model.next(), ended: () => { if (tab.target.playing()) void model.next(false); },
      pick: () => model.select(upTo(model.getSnapshot().state.entries.length)), song: () => model.play(song(`new-${state}`, 300)),
      play: () => model.steer('play') || model.command({ action: 'play' }),
      pause: () => { if (!model.steer('pause')) { tab.target.pause(); model.command({ action: 'pause' }); } },
      here: () => model.getSnapshot().elsewhere && model.transfer(),
      answer: () => tab.answer(1), settle: () => away || tab.settle(),
      drag: () => { dragged = 60 + upTo(30); on = showing(); tab.drag(dragged); },
      slow: () => { release ??= tab.holdAudio(); }, heard: async () => { await release?.(); release = undefined; },
      drop: () => { if (!away) tab.drop(); away = true; }, reconnect: () => { if (away) { away = false; return tab.reconnect(); } },
    };
    const names = Object.keys(presses);
    const made: string[] = [];
    await tab.start(); tab.hear(40);
    for (let step = 0; step < 14; step++) { const name = names[upTo(names.length)]; made.push(name); if (['next', 'ended', 'pick', 'song'].includes(name)) dragged = undefined; await presses[name](); if (upTo(3)) await turn(3); }
    await release?.();
    if (away) await tab.reconnect();
    await tab.settle(); await edits(); await tab.settle();
    const { queue, index, playing, personal } = tab.remote();
    const { state: shown } = model.getSnapshot();
    const { waiting, playing: sounding } = tab.screen();
    tab.stop();
    assert.deepEqual([shown.entries[shown.index]?.key, sounding, waiting], [queue[index].key, playing, false], `${seed}: ${made.join(', ')}`);
    if (dragged === undefined || queue[index].key !== on) return; // a drag on a track that was just ending goes with it
    const { position } = tab.screen(), held = tab.mineIs(personal!.output?.clientId) ? tab.target.position() : dragged;
    for (const [what, at] of Object.entries({ screen: position, sound: held, queue: jamPosition(tab.remote(), Date.now()) / 1000 }))
      assert.ok(Math.abs(at - dragged) < 3, `${seed}: dragged to ${dragged}, the ${what} is at ${at}: ${made.join(', ')}`);
  };
  await Promise.all(Array.from({ length: 150 }, (_, seed) => mix(seed + 1)));
});

test('an edit while a song loads leaves its start alone, and a seek elsewhere still lands', async () => {
  for (const moved of [undefined, 90_000]) {
    const tab = slowQueue(tracks());
    await tab.start(); await tab.settle();
    const release = tab.holdAudio();
    tab.model.select(1); await tab.settle();
    tab.seeks.length = 0;
    await new Promise(resolve => setTimeout(resolve, 100));
    tab.elsewhere(moved === undefined ? {} : { positionMs: moved }); await tab.answer();
    await release(); await tab.settle();
    const [start = 0] = tab.seeks;
    tab.stop();
    if (moved === undefined) assert.equal(start, 0); else assert.ok(start >= 90, String(start));
  }
});

// Just opened: the saved queue is on screen and the account queue has yet to say anything.
for (const output of ['tab', 'phone'] as const) for (const playing of [false, true]) test(`a drag before the queue's first answer lands: ${playing ? 'playing' : 'paused'}, sound last ${output === 'tab' ? 'here' : 'on the phone'}`, async () => {
  const tab = slowQueue(tracks(), { output, playing, positionMs: 50_000, saved: 0 });
  try {
    await tab.start(() => {
      assert.equal(tab.model.defer(90), true);
      assert.equal(tab.model.defer(120), true, 'the last drag wins');
      assert.equal(tab.model.getSnapshot().restoredPosition, 120);
    });
    await tab.settle();
    assert.equal(Math.round(jamPosition(tab.remote(), Date.now()) / 1000), 120);
    assert.equal(Math.round(tab.model.position()), 120);
    assert.deepEqual(tab.errors, []);
    tab.model.command({ action: 'play' });
    await tab.settle();
    assert.deepEqual([tab.target.current?.metadata.title, tab.target.playing(), Math.round(tab.target.position())], ['one', true, 120]);
  } finally { tab.stop(); }
});

test('a drag before the first answer never moves the track the queue went on to', async () => {
  const tab = slowQueue(tracks(), { index: 1, playing: false, positionMs: 50_000, saved: 0 });
  try {
    await tab.start(() => { assert.equal(tab.model.defer(120), true); });
    await tab.settle();
    assert.equal(tab.remote().positionMs, 50_000);
    assert.deepEqual([tab.target.current?.metadata.title, Math.round(tab.model.position()), tab.errors.length], ['two', 50, 0]);
  } finally { tab.stop(); }
});

test('a drag, then play, both before the first answer: it starts at the drag', async () => {
  const tab = slowQueue(tracks(), { playing: false, positionMs: 50_000, saved: 0 });
  try {
    await tab.start(() => { tab.model.defer(120); tab.model.command({ action: 'play' }); });
    await tab.settle();
    assert.deepEqual([tab.target.playing(), Math.round(tab.target.position()), tab.errors.length], [true, 120, 0]);
    assert.ok(Math.abs(jamPosition(tab.remote(), Date.now()) / 1000 - 120) < 1);
  } finally { tab.stop(); }
});

test('just opened, the bar waits where the track was left, and closing again keeps it', async () => {
  const tab = slowQueue(tracks(), { playing: false, positionMs: 50_000, saved: 0 });
  try {
    await tab.start(() => {
      assert.equal(tab.model.getSnapshot().restoredPosition, 50);
      assert.equal(tab.model.position(), 50);
    });
    await tab.settle();
    assert.equal(Math.round(tab.model.position()), 50);
  } finally { tab.stop(); }
});

for (const dragged of [true, false]) test(`play pressed before the first answer starts ${dragged ? 'at the drag' : 'where it was left'}, however long the audio takes`, async () => {
  const tab = slowQueue(tracks(), { playing: false, positionMs: 50_000, saved: 0 });
  const release = tab.holdAudio();
  try {
    await tab.start(() => { if (dragged) tab.model.defer(120); tab.model.command({ action: 'play' }); });
    await tab.settle();
    await new Promise(resolve => setTimeout(resolve, 1_300));
    await release();
    await tab.settle();
    assert.deepEqual([tab.target.playing(), Math.round(tab.target.position()), tab.errors.length], [true, dragged ? 120 : 50, 0]);
    assert.ok(Math.abs(jamPosition(tab.remote(), Date.now()) / 1000 - (dragged ? 120 : 50)) < 1, 'the queue hears where it started');
    assert.deepEqual(tab.seeks, [dragged ? 120 : 50]);
  } finally { tab.stop(); }
});
