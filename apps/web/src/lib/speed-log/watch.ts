import { version } from '$app/environment';
import { page } from '$app/state';
import { playbackEvents, urlHost, watchPlayback } from '@plyr/next-core/playback-diagnostics';
import { createSpeedOutbox, sendSpeedReport, SLOW_FRAME_MS, SpeedLog, timeHosts, type SpeedReport } from '@plyr/next-core/speed-log';
import { api, apiOrigin } from '$lib/api';
import { player } from '$lib/player.svelte';

const WAITING = 'plyr-next:speed-log:waiting';

/** Watches this tab until the returned function is called. */
export function watchSpeed() {
	const outbox = createSpeedOutbox<SpeedReport>({ read: () => localStorage.getItem(WAITING), write: value => localStorage.setItem(WAITING, value) },
		report => sendSpeedReport(report, { platform: navigator.userAgent, version: 'web', build: version }, api.sendPlaybackProblem));
	const log = new SpeedLog({
		screen: () => page.route.id ?? 'unknown',
		playing: () => player.playing,
		holding: () => `${document.querySelectorAll('*').length} elements`,
		events: playbackEvents,
		network: host => timeHosts({ 'audio host': host, api: urlHost(apiOrigin) }, (url, signal) => fetch(url, { mode: 'no-cors', cache: 'no-store', signal })),
		send: outbox.add
	});
	const origin = performance.timeOrigin;
	// a hidden tab is slowed on purpose; a stretch that spans that moment isn't a freeze
	let left = document.hidden ? Date.now() : 0, frame = 0, drew = 0;
	const seen = (at: number) => !document.hidden && at > left;

	const kinds = ['longtask', 'event'].filter(kind => PerformanceObserver.supportedEntryTypes.includes(kind));
	const observer = new PerformanceObserver(list => {
		for (const entry of list.getEntries()) {
			const at = origin + entry.startTime;
			if (!seen(at)) continue;
			if (entry.entryType === 'longtask') log.block(at, entry.duration); else log.tap(at, entry.duration);
		}
	});
	if (kinds.length) observer.observe({ entryTypes: kinds });
	const draw = (now: number) => {
		const ms = drew ? now - drew : 0, at = origin + now - ms;
		drew = now;
		if (ms > SLOW_FRAME_MS && seen(at)) {
			log.gap(at, ms);
			// Safari and Firefox don't report long tasks, and a page's code and its drawing share a thread
			if (!kinds.includes('longtask')) log.block(at, ms);
		}
		frame = requestAnimationFrame(draw);
	};
	frame = requestAnimationFrame(draw);

	const changed = () => { left = Date.now(); drew = 0; if (!document.hidden) void outbox.flush(); };
	const flush = () => void outbox.flush();
	document.addEventListener('visibilitychange', changed);
	window.addEventListener('online', flush);
	const unwatch = watchPlayback(event => log.event(event));
	flush();
	return () => {
		unwatch();
		observer.disconnect();
		cancelAnimationFrame(frame);
		document.removeEventListener('visibilitychange', changed);
		window.removeEventListener('online', flush);
	};
}
