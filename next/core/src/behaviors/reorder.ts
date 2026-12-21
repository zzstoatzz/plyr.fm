export interface Row { top: number; height: number }

export function stepForKey(key: string, position: number, total: number): number | null {
  const target = key === 'ArrowUp' ? position - 1 : key === 'ArrowDown' ? position + 1
    : key === 'Home' ? 1 : key === 'End' ? total : null;
  if (target === null || target < 1 || target > total || target === position) return null;
  return target - position;
}

/**
 * A label between two runs of rows, such as "keep playing" under up next. `at` is the first row after it; `top` is
 * where the label starts (by default right after the row above it). A row from before the label stays before it; a
 * row from after it that lands at or above `at` joins the rows before it, the way the queue's moveEntry does.
 */
export interface Split { at: number; top?: number }

function splitTop(rows: Row[], split: Split) {
  return split.top ?? rows[split.at - 1].top + rows[split.at - 1].height;
}

/** Where a row dragged by `rawOffset` from its place would land, and the offset to draw it at. */
const RUBBER = 0.25, RUBBER_MAX = 18;

export function dragTarget(rows: Row[], from: number, rawOffset: number, split?: Split) {
  const origin = rows[from];
  const before = !!split && from < split.at;
  const lastRow = before ? rows[split.at - 1] : rows[rows.length - 1];
  const min = rows[0].top - origin.top, max = lastRow.top + lastRow.height - origin.top - origin.height;
  // past the last place it can take, the row gives a little under the finger instead of freezing
  const give = (excess: number) => Math.min(RUBBER_MAX, excess * RUBBER);
  const offset = rawOffset > max ? max + give(rawOffset - max) : rawOffset < min ? min - give(min - rawOffset) : rawOffset;
  const center = origin.top + origin.height / 2 + rawOffset;
  const last = before ? split.at - 1 : rows.length - 1;
  let to = from;
  for (let index = 0; index < rows.length; index++) {
    // joining the rows above a label takes passing the label, not just the first row under it
    const middle = split && index === split.at && from > index ? splitTop(rows, split) + (rows[index].top - splitTop(rows, split)) / 2
      : rows[index].top + rows[index].height / 2;
    if (index < from && center <= middle) { to = index; break; }
    if (index > from && index <= last && center >= middle) to = index;
  }
  return { offset, to };
}

/** The section the label starts once `from` lands at `to`. */
function landedSplit(split: Split | undefined, from: number, to: number) {
  if (!split || from === to) return split?.at;
  return from >= split.at && to <= split.at ? split.at + 1 : split.at;
}

/**
 * Where every row and the label sit once `from` lands at `to`, as offsets from where they sit now. Drawing a drag
 * with these shows exactly the list the move leaves, so letting go changes nothing on screen.
 */
export function arrange(rows: Row[], from: number, to: number, split?: Split) {
  const order = rows.map((_, index) => index);
  order.splice(to, 0, ...order.splice(from, 1));
  const labelTop = split ? splitTop(rows, split) : 0;
  const labelHeight = split ? rows[split.at].top - labelTop : 0;
  const at = landedSplit(split, from, to);
  const shifts = rows.map(() => 0);
  let label = 0;
  let y = split?.at === 0 ? labelTop : rows[0].top;
  order.forEach((row, place) => {
    if (place === at) { label = y - labelTop; y += labelHeight; }
    shifts[row] = y - rows[row].top;
    y += rows[row].height;
  });
  return { shifts, label, landing: rows[from].top + shifts[from] };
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
