import type { GestureResponderEvent } from 'react-native';

export type Point = { x: number; y: number };
export type Row = { did: string; top: number; bottom: number };
type Menu = { open(clear: number): void; over(at: Point): void; lift(at?: Point): void };

/** iOS's accessibility text sizes start past this. */
export const LARGE_TEXT = 1.5;

let menu: Menu | undefined;

/** The account menu lives above the whole app; the tabs that open it, and the finger that stays down on them, live below. */
export function onAccountHold(next: Menu): () => void {
  menu = next;
  return () => { if (menu === next) menu = undefined; };
}

/** Holding the you tab opens your accounts, `clear` points above the bottom of the screen. */
export function holdAccount(clear: number) { menu?.open(clear); }

export const touchPoint = ({ nativeEvent }: GestureResponderEvent): Point => ({ x: nativeEvent.pageX, y: nativeEvent.pageY });

/** For the view around the you tab: a touch stays with the view it began on, so this follows the finger out over the menu. */
export const accountSlide = {
  onTouchMove: (event: GestureResponderEvent) => menu?.over(touchPoint(event)),
  onTouchEnd: (event: GestureResponderEvent) => menu?.lift(touchPoint(event)),
  onTouchCancel: () => menu?.lift(),
};

/** The account a finger is on. Beside, above and below the rows is none, so letting go there switches nothing. */
export function accountUnder(at: Point, left: number, view: { top: number; bottom: number }, rows: readonly Row[]): string | undefined {
  if (at.x < left || at.y < view.top || at.y >= view.bottom) return;
  return rows.find(row => at.y >= row.top && at.y < row.bottom)?.did;
}
