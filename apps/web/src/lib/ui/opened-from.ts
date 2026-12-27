import { goto } from '$app/navigation';
import type { AfterNavigate } from '@sveltejs/kit';
import { createEditorExit } from './editor-exit';

const exit = createEditorExit({
	replace: path => goto(path, { replaceState: true, invalidateAll: true }),
	back: () => history.back(),
	sheetOpen: () => !!document.querySelector('dialog[open]')
});

/** The app's layout tells every navigation. Opening the site also comes with a `from`, one without an address. */
export const noteNavigation = ({ from, type }: AfterNavigate) => exit.navigated(type === 'enter' ? undefined : from?.url.pathname);
export const leaveEditor = exit.leave;
export const backInstead = (event: MouseEvent & { currentTarget: HTMLAnchorElement }, aliases?: string[]) =>
	exit.press(event, new URL(event.currentTarget.href).pathname, aliases);
