/** Keeps the wheel over a scrolling panel from moving the page behind it. `overscroll-behavior: contain` does this in
    Chrome and Safari, but Firefox ignores it on a panel too short to scroll. Anything between the pointer and the
    panel that can still scroll that way keeps the event; sideways scrolling and pinch zoom are left alone. */
export function keepWheel(panel: HTMLElement) {
	function wheel(event: WheelEvent) {
		if (event.ctrlKey || event.shiftKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
		for (let node = event.target as Element | null; node; node = node.parentElement) {
			const room = event.deltaY < 0 ? node.scrollTop : node.scrollHeight - node.clientHeight - node.scrollTop;
			if (room >= 1 && /auto|scroll/.test(getComputedStyle(node).overflowY)) return;
			if (node === panel) break;
		}
		event.preventDefault();
	}
	panel.addEventListener('wheel', wheel, { passive: false });
	return () => panel.removeEventListener('wheel', wheel);
}
