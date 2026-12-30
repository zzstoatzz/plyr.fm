export interface Row { top: number; height: number }

/**
 * A heading over a run of rows, such as an album's name in the queue. `at` is the first row after it; `top` is where it
 * starts (by default right after the row above it). A row that lands on a heading from another run goes above it; one
 * from the same run stays under it.
 */
export interface Label {
  at: number; top?: number;
  /** A row from before this one stays before it, and a row from after it that lands at `at` joins the rows before it, the way the queue's moveEntry does. */
  wall?: boolean;
}
/** A list with one heading, and that a wall. */
export interface Split { at: number; top?: number }

const listed = (labels: Label[] | Split): Label[] => Array.isArray(labels) ? labels : [{ ...labels, wall: true }];
const topOf = (rows: Row[], label: Label) => label.top ?? rows[label.at - 1].top + rows[label.at - 1].height;
const endOf = (rows: Row[], labels: Label[], index: number) => labels[index + 1]?.at ?? rows.length;
/** Whether the row stays under this heading when it lands on the heading's first row. */
const keeps = (rows: Row[], labels: Label[], index: number, row: number) => !labels[index].wall && row >= labels[index].at && row < endOf(rows, labels, index);

const RUBBER = 0.25, RUBBER_MAX = 12;

/** Where a row dragged by `rawOffset` from its place would land, and the offset to draw it at. */
export function dragTarget(rows: Row[], from: number, rawOffset: number, headings: Label[] | Split = []) {
  const labels = listed(headings);
  const origin = rows[from];
  const wall = labels.find(label => label.wall && from < label.at);
  const last = wall ? wall.at - 1 : rows.length - 1;
  const lastRow = rows[last];
  const min = rows[0].top - origin.top, max = lastRow.top + lastRow.height - origin.top - origin.height;
  // past the last place it can take, the row gives a little under the finger instead of freezing
  const give = (excess: number) => Math.min(RUBBER_MAX, excess * RUBBER);
  const offset = rawOffset > max ? max + give(rawOffset - max) : rawOffset < min ? min - give(min - rawOffset) : rawOffset;
  const center = origin.top + origin.height / 2 + rawOffset;
  let to = from;
  for (let index = 0; index < rows.length; index++) {
    // going above a heading takes passing the heading, not just the first row under it
    const heading = index < from ? labels.findIndex(label => label.at === index) : -1;
    const top = heading >= 0 && !keeps(rows, labels, heading, from) ? topOf(rows, labels[heading]) : undefined;
    const middle = top === undefined ? rows[index].top + rows[index].height / 2 : (top + rows[index].top) / 2;
    if (index < from && center <= middle) { to = index; break; }
    if (index > from && index <= last && center >= middle) to = index;
  }
  return { offset, to };
}

/**
 * Where every row and heading sit once `from` lands at `to`, as offsets from where they sit now. Drawing a drag
 * with these shows the list the move leaves, so letting go changes nothing on screen but a heading the row may need.
 */
export function arrange(rows: Row[], from: number, to: number, headings: Label[] | Split = []) {
  const labels = listed(headings);
  const order = rows.map((_, index) => index);
  order.splice(to, 0, ...order.splice(from, 1));
  const heights = labels.map(label => rows[label.at].top - topOf(rows, label));
  // the row each heading is drawn over: the first of its run, wherever the dragged one went. With none left it stays over what follows.
  const over = labels.map((label, index) => {
    const end = endOf(rows, labels, index);
    const left = from >= label.at && from < end && from !== to && (to < label.at || to >= end || !!label.wall && to === label.at);
    return order.find(row => row >= label.at && row < end && !(left && row === from)) ?? (end < rows.length ? end : -1);
  });
  const shifts = rows.map(() => 0), moved = labels.map(() => 0);
  let y = labels[0]?.at === 0 ? topOf(rows, labels[0]) : rows[0].top;
  for (const row of order) {
    for (let index = 0; index < labels.length; index++) if (over[index] === row) { moved[index] = y - topOf(rows, labels[index]); y += heights[index]; }
    shifts[row] = y - rows[row].top;
    y += rows[row].height;
  }
  return { shifts, labels: moved, label: moved.at(-1) ?? 0, landing: rows[from].top + shifts[from] };
}

export function autoscrollVelocity(pointerY: number, top: number, bottom: number, edge = 56, max = 14) {
  if (pointerY < top + edge) return -Math.min(max, (top + edge - pointerY) / 4);
  if (pointerY > bottom - edge) return Math.min(max, (pointerY - bottom + edge) / 4);
  return 0;
}

/** The list with the item at `from` moved to sit at `to` (a drag's landing index). */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}
