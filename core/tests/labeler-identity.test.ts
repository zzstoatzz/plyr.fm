import assert from 'node:assert/strict';
import test from 'node:test';
import { LABELER, labelerChange, pointsAtNext, type PlcData } from '../src/labeler-identity.ts';

const prod: PlcData = {
	verificationMethods: { atproto: 'did:key:zQ3signing', atproto_label: 'did:key:zQ3prod' },
	services: {
		atproto_pds: { type: 'AtprotoPersonalDataServer', endpoint: 'https://phellinus.us-west.host.bsky.network' },
		atproto_labeler: { type: 'AtprotoLabeler', endpoint: 'https://moderation.plyr.fm' }
	},
	rotationKeys: ['did:key:zQ3rotation'],
	alsoKnownAs: ['at://moderation.plyr.fm']
};

test('the change moves only the label key and the labeler endpoint', () => {
	const change = labelerChange(prod);
	assert.deepEqual(change.verificationMethods, { atproto: 'did:key:zQ3signing', atproto_label: LABELER.key });
	assert.deepEqual(change.services.atproto_pds, prod.services.atproto_pds);
	assert.deepEqual(change.services.atproto_labeler, { type: 'AtprotoLabeler', endpoint: LABELER.endpoint });
	assert.equal('rotationKeys' in change, false);
	assert.equal(pointsAtNext(prod), false);
	assert.equal(pointsAtNext({ ...prod, ...change }), true);
});
