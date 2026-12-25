import test from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from '../src/api.ts';

test('the waveform of an only-you track is never asked for', async () => {
  const asked: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = async url => { asked.push(String(url)); return new Response('{}', { status: 404 }); };
  try {
    const api = createApi('https://api.example', async () => 'listener');
    assert.equal(await api.trackWaveform('at://did:plc:abc/space/fm.plyr.privateMedia/self/did:plc:abc/fm.plyr.track/3k'), null);
    assert.equal(asked.length, 0);
    await api.trackWaveform('at://did:plc:abc/fm.plyr.track/3k');
    assert.equal(asked.length, 1);
  } finally { globalThis.fetch = real; }
});

test('a report about an only-you track names no track and says it is one', async () => {
  const sent: { url: string; body: unknown }[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { sent.push({ url: String(url), body: JSON.parse(String(init?.body)) }); return new Response('{}'); };
  try {
    const api = createApi('https://api.example', async () => 'listener');
    await api.reportPlaybackProblem(null, { stage: 'player', error: 'boom' });
    await api.reportPlaybackProblem('at://did:plc:abc/fm.plyr.track/3k', { stage: 'player', error: 'boom' });
  } finally { globalThis.fetch = real; }
  assert.equal(new URL(sent[0].url).search, '');
  assert.deepEqual(sent[0].body, { stage: 'player', error: 'boom', onlyYou: true });
  assert.equal(new URL(sent[1].url).searchParams.get('uri'), 'at://did:plc:abc/fm.plyr.track/3k');
  assert.deepEqual(sent[1].body, { stage: 'player', error: 'boom' });
});
