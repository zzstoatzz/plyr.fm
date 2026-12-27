import type { WallItem, WallMonth } from './wall.ts';

/** Where a tile sits in its block, in cells. `col` and `row` start at 1; `big` is any tile larger than the small square. */
export interface WallSpot { item: WallItem; col: number; row: number; wide: number; tall: number; big: boolean }
/** A month, or a stretch of a long one, packed with no empty cell. */
export interface WallBlock { month: WallMonth; cols: number; rows: number; spots: WallSpot[]; /** goes on from the block before it, so it has no heading */ more: boolean }

/** Picks which tile of a group is drawn big: the highest, the earlier of two alike. */
type Score = (item: WallItem) => number;
const best = (items: WallItem[], score: Score) => items.reduce((top, item, index) => score(item) > score(items[top]!) ? index : top, 0);

/** An opened month is packed in stretches this long, so big covers keep turning up all the way down. */
const STRETCH = 9;
const stretches = (items: WallItem[]) => Array.from({ length: Math.ceil(items.length / STRETCH) }, (_, index) => items.slice(index * STRETCH, (index + 1) * STRETCH));

/** A big square beside a column of two small ones, `unit` cells wide each, in the order given. */
function trio(items: WallItem[], score: Score, col: number, row: number, unit: number): WallSpot[] {
  const lead = best(items, score);
  let small = 0;
  return items.map((item, index) => index === lead
    ? { item, col: lead ? col + unit : col, row, wide: 2 * unit, tall: 2, big: true }
    : { item, col: lead ? col : col + 2 * unit, row: row + small++, wide: unit, tall: 1, big: false });
}

/**
 * A narrow page: a month is the full width, three small squares across (six cells, so two tiles can halve a row).
 * One upload fills the row, two split it, and a longer month gets a big tile with the rest packed around it.
 */
export function narrowBlock(month: WallMonth, items: WallItem[], score: Score): WallBlock {
  const spots: WallSpot[] = [];
  let row = 1;
  for (let rest of stretches(items)) {
    const line = (count: number) => {
      const wide = 6 / count;
      spots.push(...rest.slice(0, count).map((item, index) => ({ item, col: index * wide + 1, row, wide, tall: 1, big: wide > 2 })));
      rest = rest.slice(count);
      row++;
    };
    if (rest.length % 3 === 1) {
      // the full-width tile takes the best place that leaves whole rows of three on both sides
      for (let before = best(rest.filter((_, index) => index % 3 === 0), score); before > 0; before--) line(3);
      spots.push({ item: rest[0]!, col: 1, row, wide: 6, tall: 2, big: true });
      rest = rest.slice(1);
      row += 2;
    } else if (rest.length > 2) {
      spots.push(...trio(rest.slice(0, 3), score, 1, row, 2));
      rest = rest.slice(3);
      row += 2;
    }
    while (rest.length) line(rest.length % 3 ? 2 : 3);
  }
  return { month, cols: 6, rows: row - 1, spots, more: false };
}

/** A wide page: every block is two small squares tall and as wide as it needs, so months sit side by side. */
export function wideBlocks(month: WallMonth, items: WallItem[], score: Score): WallBlock[] {
  return stretches(items).map((stretch, index) => {
    const spots: WallSpot[] = [];
    let col = 1;
    let rest = stretch;
    const square = () => {
      spots.push({ item: rest[0]!, col, row: 1, wide: 2, tall: 2, big: true });
      rest = rest.slice(1);
      col += 2;
    };
    // small squares come in pairs, so an even count starts with a second big one
    if (rest.length % 2 === 0) square();
    if (rest.length === 1) square();
    else {
      spots.push(...trio(rest.slice(0, 3), score, col, 1, 1));
      rest = rest.slice(3);
      col += 3;
    }
    spots.push(...rest.map((item, at) => ({ item, col: col + Math.floor(at / 2), row: at % 2 + 1, wide: 1, tall: 1, big: false })));
    return { month, cols: col - 1 + rest.length / 2, rows: 2, spots, more: index > 0 };
  });
}

/** Breaks blocks into rows, in order, each as close to `target` cells across as the whole wall allows. */
export function wallRows<Block extends { cols: number }>(blocks: Block[], target: number): Block[][] {
  const cost = [0];
  const from = [0];
  for (let end = 1; end <= blocks.length; end++) {
    cost[end] = Infinity;
    for (let start = end - 1, cols = 0; start >= 0; start--) {
      cols += blocks[start]!.cols;
      if (cols > target * 2 && start < end - 1) break;
      // a short last row keeps its squares' size instead of growing, so it costs little
      const off = end === blocks.length && cols < target ? 0.1 : Math.log(cols / target) ** 2;
      if (cost[start]! + off < cost[end]!) { cost[end] = cost[start]! + off; from[end] = start; }
    }
  }
  const rows: Block[][] = [];
  for (let end = blocks.length; end > 0; end = from[end]!) rows.unshift(blocks.slice(from[end], end));
  return rows;
}
