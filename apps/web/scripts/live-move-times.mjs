// Where the time goes when "listen here" moves the sound: each step's moment, in ms after the press.
// Both tabs are on one machine, so their clocks agree.

/** Runs in the page before its scripts. */
export function markMoves() {
	const marks = window.__moves = [];
	const mark = (step, more) => marks.push({ step, at: performance.timeOrigin + performance.now(), ...more });
	addEventListener('click', event => {
		if (event.target instanceof Element && event.target.closest('button')?.textContent?.trim() === 'listen here') mark('press');
	}, true);
	const send = WebSocket.prototype.send;
	const heard = new WeakSet();
	const pings = new Map();
	WebSocket.prototype.send = function (data) {
		if (!heard.has(this)) {
			heard.add(this);
			this.addEventListener('message', event => {
				const { type, state, id } = JSON.parse(event.data);
				if (type === 'pong' && pings.has(id)) mark('pong', { trip: performance.now() - pings.get(id) });
				if (state?.personal) mark(type, { output: state.personal.output?.connectionId });
			});
		}
		if (String(data).includes('"ping"')) pings.set(JSON.parse(data).id, performance.now());
		if (String(data).includes('"transfer"')) mark('sent');
		return send.call(this, data);
	};
	const NativeAudio = window.Audio;
	window.Audio = function (...args) {
		const audio = new NativeAudio(...args);
		for (const step of ['loadstart', 'loadedmetadata', 'seeking', 'seeked', 'playing', 'pause']) audio.addEventListener(step, () => mark(step, { position: audio.currentTime }));
		return audio;
	};
	window.Audio.prototype = NativeAudio.prototype;
}

/** One line on the last move from the tab `from` to the tab `to`. */
export async function moveTimes(to, from) {
	await to.waitForFunction(() => { const press = window.__moves.findLast(mark => mark.step === 'press'); return window.__moves.some(mark => mark.step === 'playing' && mark.at >= press.at); });
	const [there, before] = await Promise.all([to, from].map(page => page.evaluate(() => window.__moves)));
	const press = there.findLast(mark => mark.step === 'press').at;
	const after = (marks, step, since = press) => marks.find(mark => mark.at >= since && mark.step === step);
	const sent = after(there, 'sent');
	const holder = there.findLast(mark => mark.at < sent?.at && mark.output)?.output;
	const moved = there.find(mark => mark.at >= sent?.at && mark.output && mark.output !== holder);
	const told = before.find(mark => mark.at >= press && moved && mark.output === moved.output);
	const lookup = await to.evaluate(press => performance.getEntriesByType('resource').filter(entry => entry.name.includes('getPlayback'))
		.map(entry => ({ start: performance.timeOrigin + entry.startTime, end: performance.timeOrigin + entry.responseEnd })).find(entry => entry.start >= press), press);
	const loading = after(there, 'loadstart');
	const playing = after(there, 'playing', loading?.at);
	const stopped = after(before, 'pause');
	const steps = { sent: sent?.at, 'queue answered': moved?.at, 'audio address asked': lookup?.start, 'audio address here': lookup?.end, 'audio asked': loading?.at,
		'audio length known': after(there, 'loadedmetadata')?.at, 'moved to its place': after(there, 'seeked')?.at, 'sound here': playing?.at, 'other tab told': told?.at, 'other tab silent': stopped?.at };
	const said = Object.entries(steps).map(([step, at]) => `${step} ${at === undefined ? '?' : Math.round(at - press)}`).join(', ');
	const trip = Math.min(...there.filter(mark => mark.step === 'pong').map(mark => mark.trip));
	return `move, ms after the press: ${said}; one trip to the queue and back ${Math.round(trip)}; stopped at ${stopped?.position?.toFixed(2)}s, went on from ${playing?.position?.toFixed(2)}s`;
}
