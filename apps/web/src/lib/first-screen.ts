/**
 * The first screen, sent as HTML before any script (edge/first-screen.js), so a phone shows tracks while the app
 * downloads. It is these same components rendered by a second build of the app (`painting`), and it comes with the
 * answers it was drawn from, so the app starts on the same tracks. The app mounts unseen beside it and swaps in
 * once its own covers are drawn (`takeOver`). edge/first-screen-browser.js decides who gets it: signed out, with
 * nothing changed that would make the page look different.
 */
export const painting = import.meta.env.VITE_FIRST_SCREEN === '1';

/** What the first screen was drawn from, by session-reads name and key. */
export type FirstAnswers = { at: number; reads: { name: string; key: string; value: unknown }[] };

export function firstAnswers(): FirstAnswers | undefined {
	if (typeof document === 'undefined' || !('painted' in document.documentElement.dataset)) return undefined;
	try { return JSON.parse(document.getElementById('first-answers')?.textContent ?? ''); } catch { return undefined; }
}

/** For the painting build's load: every answer in hand before the page is drawn. */
export async function settled<T extends Record<string, unknown>>(data: T): Promise<{ [K in keyof T]: Awaited<T[K]> }> {
	return Object.fromEntries(await Promise.all(Object.entries(data).map(async ([key, value]) => [key, await value]))) as { [K in keyof T]: Awaited<T[K]> };
}

/** JSON that is safe inside a script element. */
export const inScript = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');

const inView = (element: Element) => {
	const box = element.getBoundingClientRect();
	return box.width > 0 && box.bottom > 0 && box.top < innerHeight;
};

let taking = false;
/** Puts the app in the first screen's place. The page calls it once its first content is in the document. */
export async function takeOver() {
	const root = document.documentElement;
	const painted = document.getElementById('first-screen');
	if (taking || !painted) return;
	taking = true;
	const app = document.getElementById('app');
	// covers find out their size a frame after they mount
	await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
	const covers = [...app?.querySelectorAll('img') ?? []].filter(inView);
	await Promise.race([
		Promise.allSettled(covers.map(cover => cover.decode())),
		new Promise(done => setTimeout(done, 600))
	]);
	const pressed = app && pressedButton(painted, app);
	const focused = painted.contains(document.activeElement);
	const { scrollY } = window;
	delete root.dataset.painted;
	painted.remove();
	document.getElementById('first-styles')?.remove();
	if (window.scrollY !== scrollY) window.scrollTo(0, scrollY);
	if (focused) document.getElementById('main')?.focus({ preventScroll: true });
	pressed?.click();
}

/** The app's own copy of the button pressed on the painted page, where nothing was listening yet. */
function pressedButton(painted: HTMLElement, app: HTMLElement) {
	const pressed = (window as { plyrPressed?: { button: HTMLButtonElement; at: number } }).plyrPressed;
	// a press from long ago would start sound out of nowhere
	if (!pressed || performance.now() - pressed.at > 5000) return undefined;
	const same = app.querySelectorAll('button')[[...painted.querySelectorAll('button')].indexOf(pressed.button)];
	const name = (button?: HTMLElement) => button && (button.ariaLabel ?? button.textContent);
	return name(same) === name(pressed.button) ? same : undefined;
}
