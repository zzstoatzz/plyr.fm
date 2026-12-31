/** A size the way Finder and Files say it: 8.2 KB, 132 MB, 1.4 GB. */
export function fileSize(bytes: number) {
	const units = ['KB', 'MB', 'GB'];
	let value = bytes / 1024;
	let unit = 0;
	while (value >= 1000 && unit < units.length - 1) { value /= 1024; unit++; }
	return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}
