import test from 'node:test';
import assert from 'node:assert/strict';
import { describeCrash, endsApp } from '../src/crash-report.ts';

const moment = { events: [{ at: 9_000, event: 'load', fields: { host: 'audio.plyr.fm' } }], now: 10_000, uptimeMs: 27_500, appState: 'background' };
const stack = [{ methodName: 'tick', lineNumber: 1, column: 20 }, { methodName: 'anonymous', lineNumber: 1, column: 300 }];

test('a timer or listener error ends the app only while it is starting', () => {
  assert.equal(endsApp(true, 5_000), true);
  assert.equal(endsApp(true, 27_500), false);
  assert.equal(endsApp(false, 5_000), false);
});

test('a crash says what broke, where in the code, and what was playing up to it', () => {
  const crash = describeCrash({ message: 'TypeError: x is undefined\n\nThis error is located at:', componentStack: '\n    at PlayerBar (address at /a/main.jsbundle:1:2)\n    at Shell (x)', stack, isFatal: true }, moment);
  assert.equal(crash.error, 'crashed 28s after launch, background: TypeError: x is undefined');
  assert.equal(crash.trail, 'stack tick@1:20 < anonymous@1:300 | in PlayerBar < Shell | -1.0s load host=audio.plyr.fm');
});

test('links and accounts stay on the phone', () => {
  const { error } = describeCrash({ message: 'bad https://a.b/c?sig=1 at://did:plc:abc/fm.plyr.track/1 did:plc:abc', stack, isFatal: false }, moment);
  assert.equal(error, 'kept running 28s after launch, background: bad [link] [link] [account]');
});

test('a report fits what the server keeps', () => {
  const events = Array.from({ length: 80 }, (_, at) => ({ at, event: 'load', fields: { detail: 'x'.repeat(60) } }));
  const deep = Array.from({ length: 50 }, () => ({ methodName: 'm'.repeat(200), lineNumber: 1, column: 1 }));
  assert.ok(describeCrash({ message: 'x', stack: deep, isFatal: true }, { ...moment, events }).trail.length <= 1600);
});
