/**
 * Ends the drags the native slider leaves hanging. iOS 26 lets a touch just beside the thumb move it without ever saying
 * that the drag started or ended, and now and then loses the end of one it announced (`tracked`). Such a drag ends once the
 * finger is up and the thumb has stopped gliding, or, when something seems left hanging, after the thumb stood still for a
 * while. A finger that was only resting carries on with its next move.
 *
 * The native slider shows no new value until an announced drag ends, so one whose end is lost asks for a fresh slider.
 */
export function createSliderDrag(complete: (value: number) => void, renew: () => void) {
  let touching = false, tracked = false;
  let at: number | undefined; // where a drag that nothing ended has got to
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settle = (wait = touching || tracked ? 2_000 : 150) => {
    clearTimeout(timer);
    if (at === undefined && !tracked) return;
    timer = setTimeout(() => {
      const value = at;
      at = undefined;
      if (value !== undefined) complete(value);
      if (!tracked) return;
      if (touching && value !== undefined) { settle(8_000); return; } // the finger may still be there
      touching = tracked = false;
      renew();
    }, wait);
  };
  return {
    touch() { touching = true; settle(); },
    lift() { touching = false; settle(); },
    start(value: number) { tracked = true; at = value; settle(); },
    move(value: number) { at = value; settle(); },
    end() { tracked = false; at = undefined; settle(); },
    dispose() { clearTimeout(timer); },
  };
}
