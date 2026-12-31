/** Opens a track's menu from right-click, or from a held touch on phones (iOS Safari never fires contextmenu for that). Without `open` a hold is left to the list, which picks the row up. */
export function pressMenu(node: HTMLElement, open: ((x: number, y: number) => void) | undefined) {
	// app.css keeps the words in here from being selected by a finger, which iOS would do on the same hold
	node.dataset.pressMenu = '';
	let timer: ReturnType<typeof setTimeout> | undefined;
	let start: { x: number; y: number; pointer: number } | undefined;
	let swallowClick = false;
	const cancel = () => { clearTimeout(timer); timer = undefined; start = undefined; };
	const linked = (target: EventTarget | null) => target instanceof Element && !!target.closest('a[href]');

	let opened = -Infinity;
	function contextmenu(event: MouseEvent) {
		if (!open || linked(event.target) || event.defaultPrevented) return;
		event.preventDefault();
		if (performance.now() - opened < 800) return;
		cancel();
		open(event.clientX, event.clientY);
	}
	function down(event: PointerEvent) {
		if (!open || event.pointerType !== 'touch' || !event.isPrimary) return;
		swallowClick = false;
		start = { x: event.clientX, y: event.clientY, pointer: event.pointerId };
		timer = setTimeout(() => {
			if (!start || !open) return;
			swallowClick = true;
			opened = performance.now();
			navigator.vibrate?.(10);
			document.documentElement.dataset.pressHeld = '';
			swallowLiftClick(start.pointer);
			open(start.x, start.y);
			start = undefined;
		}, 450);
	}
	// the menu can open under the finger; the click from lifting it must not press whatever is there now
	function swallowLiftClick(pointer: number) {
		const stop = (event: MouseEvent) => {
			done();
			event.preventDefault();
			event.stopPropagation();
		};
		const done = () => {
			swallowClick = false;
			delete document.documentElement.dataset.pressHeld;
			removeEventListener('click', stop, true);
			removeEventListener('pointerup', lifted, true);
			removeEventListener('pointercancel', lifted, true);
		};
		const lifted = (event: PointerEvent) => {
			if (event.pointerId !== pointer) return;
			removeEventListener('pointerup', lifted, true);
			removeEventListener('pointercancel', lifted, true);
			if (event.type === 'pointercancel') done();
			else setTimeout(done, 400);
		};
		addEventListener('pointerup', lifted, true);
		addEventListener('pointercancel', lifted, true);
		addEventListener('click', stop, true);
	}
	function move(event: PointerEvent) {
		if (start?.pointer === event.pointerId && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) cancel();
	}
	function click(event: MouseEvent) {
		if (!swallowClick) return;
		swallowClick = false;
		event.preventDefault();
		event.stopPropagation();
	}
	node.addEventListener('contextmenu', contextmenu);
	node.addEventListener('pointerdown', down);
	node.addEventListener('pointermove', move);
	node.addEventListener('pointerup', cancel);
	node.addEventListener('pointercancel', cancel);
	node.addEventListener('click', click, true);
	return {
		update(next: typeof open) { open = next; if (!open) cancel(); },
		destroy() {
			cancel();
			node.removeEventListener('contextmenu', contextmenu);
			node.removeEventListener('pointerdown', down);
			node.removeEventListener('pointermove', move);
			node.removeEventListener('pointerup', cancel);
			node.removeEventListener('pointercancel', cancel);
			node.removeEventListener('click', click, true);
		}
	};
}
