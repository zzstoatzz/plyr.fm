import assert from 'node:assert/strict';
import test from 'node:test';
import { isExplicit, recordSelfLabels, trackSelfLabels, withTrackSelfLabels } from '../src/content-labels.ts';

test('explicit and sexual are separate self-labels; explicit never becomes sexual', () => {
  assert.deepEqual(trackSelfLabels({}), []);
  assert.deepEqual(trackSelfLabels({ explicit: true }), ['explicit']);
  assert.deepEqual(trackSelfLabels({ sexual: true }), ['sexual']);
  assert.deepEqual(trackSelfLabels({ explicit: true, sexual: true }), ['explicit', 'sexual']);
});

test('a track is explicit only when it carries the explicit self-label', () => {
  assert.equal(isExplicit({ moderation: { self_labels: ['explicit'], operator_labels: [] } }), true);
  assert.equal(isExplicit({ moderation: { self_labels: ['sexual'], operator_labels: [] } }), false);
  assert.equal(isExplicit({}), false);
});

test('editing explicit or sexual keeps every other self-label and drops an empty set', () => {
  const record = { title: 't', labels: { $type: 'com.atproto.label.defs#selfLabels', values: [{ val: 'sexual' }, { val: 'nudity' }] } };
  assert.deepEqual(recordSelfLabels(withTrackSelfLabels(record, { sexual: false, explicit: true })), ['nudity', 'explicit']);
  assert.deepEqual(recordSelfLabels(withTrackSelfLabels(record, {})), ['sexual', 'nudity']);
  const cleared = withTrackSelfLabels({ title: 't', labels: { $type: 'com.atproto.label.defs#selfLabels', values: [{ val: 'sexual' }] } }, { sexual: false });
  assert.equal('labels' in cleared, false);
  assert.deepEqual(recordSelfLabels({ labels: { $type: 'other', values: [{ val: 'x' }] } }), []);
});
