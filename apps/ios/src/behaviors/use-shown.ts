import { useEffect, useRef, useState } from 'react';

// a sheet can take over a second to finish appearing; asking again while it does would tear it down halfway
const TRY_AGAIN_MS = 3000;

/**
 * iOS drops a Modal asked for while another screen, such as the sign-in window, is opening or closing, and never says so.
 * Spread the answer onto a Modal that can follow one: while `wanted`, it is asked for again until iOS reports it on screen.
 * Each try starts the Modal's contents afresh.
 */
export function useShown(wanted: boolean) {
  const [attempt, setAttempt] = useState(0);
  const shown = useRef(false);
  useEffect(() => {
    if (!wanted) return;
    shown.current = false;
    const timer = setInterval(() => {
      if (shown.current) clearInterval(timer);
      else setAttempt(count => count + 1);
    }, TRY_AGAIN_MS);
    return () => clearInterval(timer);
  }, [wanted]);
  return { key: attempt, onShow: () => { shown.current = true; } };
}
