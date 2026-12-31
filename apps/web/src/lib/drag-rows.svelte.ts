import { tick } from 'svelte';
import { arrange, autoscrollVelocity, dragTarget, type Label, type Row } from '@plyr/next-core/behaviors/reorder';
import { reducedMotion, springAnimation } from './motion';

/** A list whose rows are picked up and put down where they belong: the queue, a playlist, an album. */
export interface DragList {
	/** every row that can move, top to bottom */
	rows: () => HTMLElement[];
	/** where a row is in the list `move` changes */
	indexOf: (row: HTMLElement) => number;
	/** headings between the rows: `at` is the list index of the first row under one */
	heads?: () => { node: HTMLElement; at: number; wall: boolean }[];
	/** what stays the same about a row or heading when the list around it changes */
	name: (node: HTMLElement) => string;
	/** the list itself: a drag is dropped when it is replaced underneath */
	source: () => unknown;
	canMove: (index: number) => boolean;
	move: (from: number, to: number) => void;
	/** a row was picked up */
	lifted?: () => void;
}

interface Drag { index: number; pointer: number; source: unknown; y: number; scroll: number; offset: number; to: number; rows: Row[]; heads: Label[]; headAt: number[]; shifts: number[]; labels: number[]; nodes: HTMLElement[]; from: number; scroller: HTMLElement; frame?: number; clientY: number }
interface Press { index: number; pointer: number; x: number; y: number; touch: boolean; node: HTMLElement; timer?: ReturnType<typeof setTimeout> }

/** One drag for every list: a mouse drags the row, a finger holds it first, and the handle picks it up at once. */
export function dragRows(list: DragList) {
	let drag = $state.raw<Drag>();
	let press: Press | undefined;
	let suppressClickUntil = 0;

	const heads = () => list.heads?.() ?? [];
	const movable = () => [...list.rows(), ...heads().map(head => head.node)];

	function pressStart(event: PointerEvent, index: number, handle = false) {
		if (event.button !== 0 || !event.isPrimary || !list.canMove(index) || drag || press) return;
		const target = event.target as Element;
		// A held touch may start on the cover or title too; a mouse drag starting there would fight the link and button.
		if (!handle && event.pointerType !== 'touch' && target.closest('button, a')) return;
		const node = event.currentTarget as HTMLElement;
		press = { index, pointer: event.pointerId, x: event.clientX, y: event.clientY, touch: event.pointerType === 'touch', node: node.closest('li') ?? node };
		if (handle) begin(event);
		else if (press.touch) press.timer = setTimeout(() => { if (press) { navigator.vibrate?.(10); begin(event); } }, 320);
	}

	function cancelPress() {
		if (press) { clearTimeout(press.timer); press = undefined; }
	}

	function begin(event: PointerEvent) {
		const current = press;
		if (!current) return;
		clearTimeout(current.timer);
		// a row still gliding from the last drop is measured where it ends up
		for (const node of movable()) for (const animation of node.getAnimations()) animation.finish();
		const nodes = list.rows();
		const from = nodes.indexOf(current.node);
		if (from < 0) { press = undefined; return; }
		const scroller = current.node.closest<HTMLElement>('aside') ?? document.scrollingElement as HTMLElement;
		const rects = nodes.map(node => node.getBoundingClientRect());
		const gap = rects.length > 1 ? Math.max(0, rects[1].top - rects[0].bottom) : 0;
		try { current.node.setPointerCapture(current.pointer); } catch { /* the pointer already ended */ }
		list.lifted?.();
		// each heading goes along with the rows under it
		const over = heads();
		const labels = over.map(({ node, at, wall }): Label => ({ at: nodes.findIndex(row => list.indexOf(row) >= at), top: node.getBoundingClientRect().top, wall }));
		drag = { index: current.index, from, to: from, pointer: current.pointer, source: list.source(), y: current.y, clientY: event.clientY, scroll: scroller.scrollTop, offset: 0,
			rows: rects.map(rect => ({ top: rect.top, height: rect.height + gap })), heads: labels, headAt: over.map(head => head.at), shifts: nodes.map(() => 0), labels: labels.map(() => 0), nodes, scroller };
		press = undefined;
		drag.frame = requestAnimationFrame(autoscroll);
		track(event.clientY);
	}

	function pressMove(event: PointerEvent) {
		if (drag?.pointer === event.pointerId) { event.preventDefault(); track(event.clientY); return; }
		if (press?.pointer !== event.pointerId) return;
		if (!press.touch && !(event.buttons & 1)) { press = undefined; return; }
		const dx = event.clientX - press.x, dy = event.clientY - press.y;
		if (press.touch) { if (Math.hypot(dx, dy) > 8) cancelPress(); return; }
		if (Math.abs(dy) > 6 && Math.abs(dy) > Math.abs(dx)) begin(event);
	}

	function track(clientY: number) {
		const current = drag;
		if (!current) return;
		if (current.source !== list.source()) { endDrag(false); return; }
		const raw = clientY - current.y + current.scroller.scrollTop - current.scroll;
		const { offset, to } = dragTarget(current.rows, current.from, raw, current.heads);
		if (to === current.to) { drag = { ...current, offset, clientY }; return; }
		navigator.vibrate?.(5);
		drag = { ...current, offset, to, clientY, ...arrange(current.rows, current.from, to, current.heads) };
	}

	function autoscroll() {
		const current = drag;
		if (!current) return;
		const bounds = current.scroller === document.scrollingElement ? { top: 0, bottom: innerHeight } : current.scroller.getBoundingClientRect();
		const velocity = autoscrollVelocity(current.clientY, bounds.top, bounds.bottom);
		if (velocity) { current.scroller.scrollTop += velocity; track(current.clientY); }
		if (drag) drag.frame = requestAnimationFrame(autoscroll);
	}

	function pressEnd(event: PointerEvent, apply: boolean) {
		if (press?.pointer === event.pointerId) cancelPress();
		if (drag?.pointer === event.pointerId) endDrag(apply);
	}

	function endDrag(apply: boolean) {
		const current = drag;
		drag = undefined;
		if (!current) return;
		if (current.frame !== undefined) cancelAnimationFrame(current.frame);
		suppressClicks();
		const lifted = current.nodes[current.from];
		const { boxShadow, borderColor, backgroundColor } = getComputedStyle(lifted);
		const key = list.name(lifted);
		// rows and labels glide from where the drag drew them to where the list put them, the lifted row easing back down
		glide(() => {
			if (!apply || current.to === current.from || list.source() !== current.source) return;
			const target = current.nodes[current.to] && list.indexOf(current.nodes[current.to]);
			if (Number.isInteger(target)) list.move(current.index, target);
		}, (node, dy) => {
			if (list.name(node) !== key) return false;
			node.animate([{ transform: `translateY(${dy}px) scale(1.02)`, boxShadow, borderColor, backgroundColor, zIndex: 2 },
				{ transform: 'none', boxShadow: '0 0 0 transparent', borderColor: 'transparent', backgroundColor: 'transparent', zIndex: 2 }], springAnimation('snap'));
			return true;
		});
	}

	/** Makes a change to the list, then lets everything that stays glide from where it was. A heading that wasn't there fades in. */
	function glide(change: () => void, own?: (node: HTMLElement, dy: number) => boolean) {
		const before = new Map(movable().map(node => [list.name(node), node.getBoundingClientRect().top]));
		change();
		void tick().then(() => {
			if (reducedMotion()) return;
			const seen = (top: number) => top > -80 && top < innerHeight + 80;
			const headings = new Set(heads().map(head => head.node));
			const moves = movable().map(node => ({ node, was: before.get(list.name(node)), top: node.getBoundingClientRect().top }));
			for (const { node, was, top } of moves) {
				if (own?.(node, was === undefined ? 0 : was - top)) continue;
				if (was === undefined) { if (headings.has(node)) node.animate([{ opacity: 0 }, { opacity: 1 }], springAnimation('snap')); }
				else if (Math.abs(was - top) > 0.5 && (seen(was) || seen(top))) node.animate([{ transform: `translateY(${was - top}px)` }, { transform: 'none' }], springAnimation('snap'));
			}
		});
	}

	/** Where the drag draws the row at this list index. */
	function shift(index: number) {
		const current = drag;
		if (!current) return '';
		const at = current.nodes.findIndex(node => list.indexOf(node) === index);
		if (at < 0) return '';
		const y = at === current.from ? current.offset : current.shifts[at];
		return y ? `transform: translateY(${y}px)${at === current.from ? ' scale(1.02)' : ''}` : at === current.from ? 'transform: scale(1.02)' : '';
	}

	function headShift(at: number) {
		const y = drag?.labels[drag.headAt.indexOf(at)];
		return y ? `transform: translateY(${y}px)` : '';
	}

	/** For the list's element: the page stays still under a held row. Off, the list costs scrolling nothing. */
	function holdScroll(node: HTMLElement, on = true) {
		const stop = (event: TouchEvent) => { if (drag) event.preventDefault(); };
		const set = (on: boolean) => { node.removeEventListener('touchmove', stop); if (on) node.addEventListener('touchmove', stop, { passive: false }); };
		set(on);
		return { update: (on = true) => set(on), destroy: () => set(false) };
	}

	/** The click that ends a drag or a swipe isn't a press on the row. */
	function suppressClicks() { suppressClickUntil = performance.now() + 350; }
	function clickCapture(event: MouseEvent) {
		if (performance.now() >= suppressClickUntil || event.detail === 0) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		suppressClickUntil = 0;
	}

	return {
		get active() { return !!drag; },
		/** the list index of the row being dragged */
		get index() { return drag?.index; },
		pressStart, pressMove, pressEnd, cancelPress, glide, shift, headShift, holdScroll, suppressClicks, clickCapture,
		contextMenu(event: Event) { if (press?.touch || drag) event.preventDefault(); }
	};
}
