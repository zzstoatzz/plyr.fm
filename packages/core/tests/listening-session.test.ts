import assert from 'node:assert/strict';
import test from 'node:test';
import { ListeningSession, type ListeningObservation } from '../src/listening-session.ts';

const sample = (positionSeconds: number, monotonicMs = positionSeconds * 1000): ListeningObservation => ({
	positionSeconds, monotonicMs, playing: true, buffering: false
});

test('qualifies real progress once at the duration-aware threshold', () => {
	const session = new ListeningSession();
	const token = session.begin('track', 'occurrence', 20);
	assert.equal(session.observe(token, sample(0)), null);
	assert.equal(session.observe(token, sample(9.99)), null);
	assert.equal(session.observe(token, sample(10))?.occurrenceId, 'occurrence');
	assert.equal(session.observe(token, sample(15)), null);
});

test('sparse background progress is evidence when media and monotonic clocks agree', () => {
	const session = new ListeningSession();
	const token = session.begin('track', 'occurrence', 180);
	session.observe(token, sample(0));
	assert.equal(session.observe(token, sample(30))?.occurrenceId, 'occurrence');
});

test('unknown duration waits thirty seconds, but real media duration supersedes metadata', () => {
	const session = new ListeningSession();
	const token = session.begin('track', 'occurrence');
	session.observe(token, sample(0));
	assert.equal(session.observe(token, sample(10)), null);
	assert.equal(session.observe(token, { ...sample(11), durationSeconds: 20 })?.occurrenceId, 'occurrence');
});

test('pause, buffering, restoration and unexplained jumps earn no listening', () => {
	const session = new ListeningSession();
	const token = session.begin('track', 'occurrence', 200);
	session.observe(token, sample(100, 0));
	session.observe(token, { ...sample(130, 1000), playing: false });
	session.observe(token, sample(130, 60_000));
	session.observe(token, { ...sample(130, 65_000), buffering: true });
	session.observe(token, sample(130, 70_000));
	session.observe(token, sample(195, 71_000));
	assert.equal(session.listenedSeconds, 0);
	assert.equal(session.observe(token, sample(196, 72_000)), null);
	assert.equal(session.listenedSeconds, 1);
});

test('explicit asynchronous seek suppresses intermediate samples and resumes from a fresh baseline', () => {
	const session = new ListeningSession();
	const token = session.begin('track', 'occurrence', 200);
	session.observe(token, sample(0));
	session.observe(token, sample(5));
	session.discontinue(token);
	session.observe(token, sample(100, 6000));
	session.settle(token);
	session.observe(token, sample(100, 7000));
	assert.equal(session.listenedSeconds, 5);
	assert.equal(session.observe(token, sample(124, 31_000)), null);
	assert.equal(session.observe(token, sample(125, 32_000))?.occurrenceId, 'occurrence');
});

test('rapid source switches reject stale observations and duplicate records get new occurrences', () => {
	const session = new ListeningSession();
	const old = session.begin('A', 'first', 20);
	session.observe(old, sample(0));
	session.begin('B', 'second', 20);
	const current = session.begin('A', 'third', 20);
	assert.equal(session.observe(old, sample(30)), null);
	session.discontinue(old);
	session.observe(current, sample(0));
	assert.equal(session.observe(current, sample(10))?.occurrenceId, 'third');
	session.stop();
	assert.equal(session.observe(current, sample(30)), null);
});

test('backward movement alone never fabricates a repeat occurrence', () => {
	const session = new ListeningSession();
	const token = session.begin('track', 'first', 20);
	session.observe(token, sample(10, 0));
	session.observe(token, sample(0, 1000));
	assert.equal(session.listenedSeconds, 0);
	session.observe(token, sample(10, 11_000));
	const repeated = session.begin('track', 'repeat', 20);
	session.observe(repeated, sample(0, 12_000));
	assert.equal(session.observe(repeated, sample(10, 22_000))?.occurrenceId, 'repeat');
});

test('invalid observations and backwards monotonic clocks cannot add credit', () => {
	const session = new ListeningSession();
	const token = session.begin('track', 'occurrence', 20);
	session.observe(token, sample(0, 100));
	session.observe(token, sample(10, 50));
	session.observe(token, sample(Number.NaN));
	session.observe(token, sample(20, 500));
	assert.equal(session.listenedSeconds, 0);
});

test('a short track qualifies from its final paused observation without needing an intermediate tick', () => {
	const session = new ListeningSession();
	const token = session.begin('track', 'short', 0.4);
	session.observe(token, sample(0));
	assert.equal(session.observe(token, { ...sample(0.4), playing: false })?.occurrenceId, 'short');
	assert.equal(session.observe(token, { ...sample(0.4, 1000), playing: false }), null);
});

test('pause and buffering preserve progress up to the transition and exclude the subsequent gap', () => {
	for (const stopped of [{ playing: false }, { buffering: true }]) {
		const session = new ListeningSession();
		const token = session.begin('track', 'occurrence', 10);
		session.observe(token, sample(0));
		session.observe(token, { ...sample(2), ...stopped });
		assert.equal(session.listenedSeconds, 2);
		session.observe(token, { ...sample(2, 20_000), ...stopped });
		assert.equal(session.listenedSeconds, 2);
		session.observe(token, sample(2, 21_000));
		assert.equal(session.listenedSeconds, 2);
		assert.equal(session.observe(token, sample(5, 24_000))?.occurrenceId, 'occurrence');
	}
});

/** plays `seconds` of the track from `from`, one report a second, and returns what qualified */
function hear(session: ListeningSession, token: number, from: number, seconds: number) {
	const plays = [];
	for (let second = 0; second <= seconds; second++) {
		const play = session.observe(token, sample(from + second, second * 1000));
		if (play) plays.push(play);
	}
	return plays;
}

test('a listen that moves before the mark counts once, on the device where it gets there', () => {
	const desktop = new ListeningSession(), phone = new ListeningSession();
	assert.deepEqual(hear(desktop, desktop.begin('track', 'desktop', 200), 0, 20), []);
	const token = phone.begin('track', 'phone', 200);
	phone.carry(desktop.listen!);
	assert.deepEqual(hear(phone, token, 20, 9), [], 'twenty and nine seconds are not enough');
	const [play, ...rest] = hear(phone, token, 29, 40);
	assert.equal(play.occurrenceId, 'desktop');
	assert.equal(play.startedAtMs, desktop.listen!.startedAtMs);
	assert.equal(play.carried, true);
	assert.deepEqual(rest, []);
});

test('a listen that moves after the mark is reported under the id it already has', () => {
	const desktop = new ListeningSession(), phone = new ListeningSession();
	const [first] = hear(desktop, desktop.begin('track', 'desktop', 200), 0, 40);
	const token = phone.begin('track', 'phone', 200);
	phone.carry(desktop.listen!);
	assert.equal(phone.observe(token, { ...sample(40), playing: false }), null, 'loading it is not listening');
	const again = hear(phone, token, 40, 60);
	assert.deepEqual(again.map(play => [play.occurrenceId, play.startedAtMs]), [[first.occurrenceId, first.startedAtMs]]);
});

test('the sound coming back does not report the same listen again, and a replay is a new one', () => {
	const desktop = new ListeningSession(), phone = new ListeningSession();
	const token = desktop.begin('track', 'desktop', 200);
	assert.equal(hear(desktop, token, 0, 40).length, 1);
	const other = phone.begin('track', 'phone', 200);
	phone.carry(desktop.listen!);
	hear(phone, other, 40, 40);
	desktop.carry(phone.listen!);
	assert.deepEqual(hear(desktop, token, 80, 40), []);
	const replay = desktop.begin('track', 'replay', 200);
	const [play] = hear(desktop, replay, 0, 40);
	assert.equal(play.occurrenceId, 'replay');
	assert.equal(play.carried, undefined);
});
