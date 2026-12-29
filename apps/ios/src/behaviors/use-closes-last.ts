import { useLayoutEffect, useState } from 'react';
import { shareOpen } from '../share-open';
import { sheetsAside } from './sheets-aside';

/**
 * Whether a window that has others on top of it (now playing) should still be mounted. Taking it down with a sheet or
 * the share sheet over it, or still sliding off it, makes iOS dismiss only the top one: the one under it stays behind as
 * an empty window over the whole app that takes every touch. So it goes last, once the others are gone.
 */
export function useClosesLast(wanted: boolean): boolean {
  const [mounted, setMounted] = useState(wanted);
  useLayoutEffect(() => {
    if (wanted) { setMounted(true); return; }
    if (!shareOpen.now && !sheetsAside.any) { setMounted(false); return; }
    let live = true;
    void (async () => {
      // the share sheet is the person's to close, so this waits for them
      await shareOpen.over();
      if (!live) return;
      const putBack = await sheetsAside.hide();
      if (live) setMounted(false); else putBack();
    })();
    return () => { live = false; };
  }, [wanted]);
  return wanted || mounted;
}
