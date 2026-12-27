const KEY = 'plyr-next:speed-log';
let stop: (() => void) | undefined;

export function speedLogOn() {
	try { return localStorage.getItem(KEY) === 'on'; } catch { return false; }
}

/** Starts the speed log if this browser turned it on; its code isn't even downloaded otherwise. */
export function runSpeedLog() {
	const end = () => { stop?.(); stop = undefined; };
	end();
	if (!speedLogOn()) return end;
	let ended = false;
	stop = () => { ended = true; };
	void import('./watch').then(({ watchSpeed }) => { if (!ended) stop = watchSpeed(); }).catch(() => {});
	return end;
}

export function setSpeedLog(on: boolean) {
	try { if (on) localStorage.setItem(KEY, 'on'); else localStorage.removeItem(KEY); } catch { /* storage is off, so the log stays off */ }
	runSpeedLog();
}
