export type Point = { x: number; y: number };
export type Frame = { x: number; y: number; width: number; height: number };
/** `scroll` moves the rows by `dy` and says whether there was any way left to go. */
export type SlidePanel = { frame(): Frame | undefined; scroll(dy: number): boolean };
export type SlideRow = { frame(): Frame | undefined; mark(on: boolean): void; choose(): void };

/** A thumb drifts this far just holding still, and the menu can open right under it. */
const DRIFT = 12;
/** This close to the end of a menu too tall for the screen, a finger scrolls it. */
const EDGE = 44;
const STEP = 6;

/**
 * Hold, slide to a row, let go: follows the finger that opened a menu over that menu's rows.
 * Letting go anywhere else leaves the menu open for a tap.
 */
export function createMenuSlide(tick: () => void) {
  const rows = new Set<SlideRow>();
  let panel: SlidePanel | undefined;
  let from: Point | undefined, at: Point | undefined, marked: SlideRow | undefined;
  let moved = false;
  let scrolling: ReturnType<typeof setInterval> | undefined;

  function mark(row: SlideRow | undefined) {
    if (row === marked) return;
    marked?.mark(false);
    marked = row;
    if (row) { row.mark(true); tick(); }
  }
  function stop() { clearInterval(scrolling); scrolling = undefined; }
  function pull() {
    const view = panel?.frame();
    if (!panel || !view || !at || !moved || !holds(view, at)) return 0;
    return at.y < view.y + EDGE ? -STEP : at.y > view.y + view.height - EDGE ? STEP : 0;
  }
  function look() {
    const view = panel?.frame(), point = at;
    mark(point && moved && view && holds(view, point) ? [...rows].find(row => {
      const frame = row.frame();
      return !!frame && point.y >= frame.y && point.y < frame.y + frame.height;
    }) : undefined);
  }
  function over(point: Point) {
    if (!from) return;
    at = point;
    moved ||= Math.hypot(point.x - from.x, point.y - from.y) > DRIFT;
    look();
    if (!pull()) stop();
    else scrolling ??= setInterval(() => {
      const dy = pull();
      if (!dy || !panel?.scroll(dy)) stop();
      look();
    }, 16);
  }
  function lift(point?: Point) {
    if (point) over(point);
    const row = point && marked;
    stop();
    from = at = undefined;
    moved = false;
    mark(undefined);
    if (row) row.choose();
  }
  return {
    begin(point: Point) { lift(); from = point; },
    over,
    /** Without a point, the touch was taken away: nothing is chosen. */
    lift,
    open(next: SlidePanel) { panel = next; return () => { if (panel === next) { panel = undefined; stop(); } }; },
    add(row: SlideRow) { rows.add(row); return () => { rows.delete(row); if (marked === row) marked = undefined; }; },
  };
}

export type MenuSlide = ReturnType<typeof createMenuSlide>;

const holds = (view: Frame, at: Point) => at.x >= view.x && at.x < view.x + view.width && at.y >= view.y && at.y < view.y + view.height;
