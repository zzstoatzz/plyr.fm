let holding = 0;

/** Keeps the page from scrolling under something drawn over it. Returns the way to let go. */
export function holdPage() {
	const { classList } = document.documentElement;
	if (!holding++) classList.add('held');
	return () => { if (!--holding) classList.remove('held'); };
}
