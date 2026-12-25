import { beforeNavigate } from '$app/navigation';
import type { BeforeNavigate } from '@sveltejs/kit';

const answered = new WeakSet<BeforeNavigate>();
/** Whether the browser's back is for a dialog on top of the page, not for the page. */
export const forDialog = (navigation: BeforeNavigate) => navigation.type === 'popstate'
  && (answered.has(navigation) || !!document.querySelector('dialog:is(.sheet, .now-sheet)[open]'));

/** The browser's back closes what is open on top of the page and leaves the page where it is. Call while a component starts. */
export function backCloses(open: () => boolean, close: () => void) {
  beforeNavigate(navigation => {
    if (navigation.type !== 'popstate' || answered.has(navigation) || !open()) return;
    answered.add(navigation);
    navigation.cancel();
    close();
  });
}
