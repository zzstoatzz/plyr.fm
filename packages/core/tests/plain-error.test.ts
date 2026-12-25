import assert from 'node:assert/strict';
import test from 'node:test';
import { PlainError, plainMessage, sayFailure } from '../src/plain-error.ts';
import { RepoResponseError } from '../src/publishing/repo-rpc.ts';
import { storageRefusal, UploadRequestError } from '../src/publishing/upload-transport.ts';

const host = (status: number, error: string, message?: string) => new RepoResponseError({ ok: false, status, data: { error, message } });

test('only copy written for people reaches the screen word for word', () => {
  assert.equal(sayFailure(new PlainError('pick an audio file'), 'fallback'), 'pick an audio file');
  assert.equal(sayFailure(new Error('invalid upload admission.'), 'could not upload this.'), 'could not upload this.');
  assert.equal(sayFailure(new Error('TlsInitializationFailed'), 'could not upload this.'), 'could not upload this.');
  assert.equal(sayFailure('a string', 'fallback'), 'fallback');
  assert.equal(plainMessage(new Error('active upload limit reached')), undefined);
});

test('a PDS refusal becomes plain words, never its error name', () => {
  for (const [failure, words] of [
    [host(400, 'RecordNotFound', 'Could not locate record: at://did:plc:x/fm.plyr.track/1'), 'this was deleted or moved. reload and try again.'],
    [host(400, 'InvalidSwap', 'Record was at bafy...'), 'this changed somewhere else. reload and try again.'],
    [host(401, 'ExpiredToken'), 'sign in again to keep going.'],
    [host(413, 'BlobTooLarge'), 'this file is too big for your PDS.'],
    [host(502, 'UpstreamFailure'), "your PDS couldn't finish that. try again in a moment."],
  ] as const) {
    const shown = sayFailure(failure, 'fallback');
    assert.equal(shown, words);
    assert.doesNotMatch(shown, /RecordNotFound|InvalidSwap|bafy|did:plc|>/);
  }
});

test('a dropped connection says so, on every browser and on iOS', () => {
  for (const message of ['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.', 'Network request failed', 'The network connection was lost.'])
    assert.equal(plainMessage(new TypeError(message)), "plyr.fm can't be reached. check your connection and try again.");
  // the iPhone app's fetch throws a plain Error with iOS's reason
  for (const reason of ['The Internet connection appears to be offline.', 'Could not connect to the server.', 'A server with the specified hostname could not be found.'])
    assert.equal(plainMessage(new Error(`fetch failed: ${reason}`)), "plyr.fm can't be reached. check your connection and try again.");
  assert.equal(plainMessage(new Error('fetch failed: The operation was aborted.')), undefined);
  assert.equal(plainMessage(new TypeError("Cannot read properties of undefined (reading 'x')")), undefined);
  // the same drop through an OAuth session's fetch, which wraps it in a FetchRequestError
  assert.equal(plainMessage(Object.assign(new Error('Network request failed'), { statusCode: 500, request: {} })), "plyr.fm can't be reached. check your connection and try again.");
});

test('the upload service’s own error text is kept for telling refusals apart, never shown', () => {
  const failure = new UploadRequestError(429, storageRefusal(429), 'active upload limit reached');
  assert.equal(sayFailure(failure, 'fallback'), 'you have a lot of uploads going. try again when one finishes.');
  assert.equal(failure.code, 'active upload limit reached');
  for (const status of [400, 409, 410, 413, 422, 429, 500, 503]) assert.doesNotMatch(storageRefusal(status), /upload (operation|limit|reservation)|invalid|reached/);
});
