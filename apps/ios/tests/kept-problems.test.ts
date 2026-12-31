import test from 'node:test';
import assert from 'node:assert/strict';
import { KeptProblems } from '../src/kept-problems.ts';

const problem = { stage: 'player' as const, error: 'The network connection was lost.', trail: '-0.0s player error' };

function rig() {
  const values = new Map<string, string>(), sent: { uri: string | null; trail?: string }[] = [];
  const state = { answer: 'offline' as 'offline' | 'refused' | 'ok', sent };
  const make = () => new KeptProblems({ read: key => values.get(key) ?? null, write: (key, value) => { values.set(key, value); } },
    async (uri, report) => { if (state.answer !== 'ok') throw new Error(state.answer); sent.push({ uri, trail: report.trail }); },
    error => (error as Error).message === 'refused');
  return { state, make };
}

test('a report that could not be sent arrives later, also after a restart, and once', async () => {
  const { state, make } = rig();
  await make().report('at://ice', problem, Date.now() - 60_000);
  assert.equal(state.sent.length, 0);
  state.answer = 'ok';
  const kept = make();
  await kept.flush();
  await kept.flush();
  assert.equal(state.sent.length, 1);
  assert.match(state.sent[0].trail ?? '', /^sent 60s late \| -0\.0s player error$/);
});

test('one the appview refuses is let go, and the list stays short', async () => {
  const { state, make } = rig(), kept = make();
  for (let i = 0; i < 14; i++) await kept.report(`at://${i}`, problem);
  state.answer = 'ok';
  await kept.flush();
  assert.deepEqual(state.sent.map(item => item.uri), Array.from({ length: 10 }, (_, i) => `at://${i + 4}`));
  state.answer = 'refused';
  await kept.report('at://gone', problem);
  state.answer = 'ok';
  await kept.flush();
  assert.equal(state.sent.length, 10);
});
