let mounted = new Set<HTMLElement>();

/** Rows in this frame are laid out at its end; one mounted later waits for the next. */
function laidOut() {
  const rows = mounted;
  mounted = new Set();
  requestAnimationFrame(() => {
    for (const row of rows) row.style.contentVisibility = 'auto';
  });
}

/**
 * A list row the browser may skip while it's off screen; otherwise a playing track repaints every row of a long
 * list. The row is laid out once first, because `contain-intrinsic-height: auto` then holds its real height:
 * skipped from the start, it would sit at a guess, and coming back to a long list would land on the wrong rows.
 */
export function restOffScreen(node: HTMLElement) {
  node.style.setProperty('contain-intrinsic-height', 'auto none');
  if (!mounted.size) requestAnimationFrame(laidOut);
  mounted.add(node);
}
