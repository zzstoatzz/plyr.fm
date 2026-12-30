export type Device = 'iphone' | 'android' | 'mac' | 'windows' | 'linux' | 'other';

/** which app to offer first. A guess for ordering a page, never a reason to hide the others. */
export function deviceOf(agent: string, touchPoints: number): Device {
	if (/iPhone|iPad|iPod/.test(agent)) return 'iphone';
	if (/Android/.test(agent)) return 'android';
	// an iPad says it is a Mac, but no Mac has a touch screen
	if (/Macintosh/.test(agent)) return touchPoints > 1 ? 'iphone' : 'mac';
	if (/Windows NT/.test(agent)) return 'windows';
	if (/Linux/.test(agent) && !/CrOS/.test(agent)) return 'linux';
	return 'other';
}
