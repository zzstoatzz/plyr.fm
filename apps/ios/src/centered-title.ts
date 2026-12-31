/**
 * How far to move a title that sits in the middle of the room between a header's buttons, for it to sit in the middle of the
 * screen: all the way when it fits there, otherwise as far as the buttons let it, as the system's own headers do.
 */
export function centeredTitle({ header, x, width, title }: { header: number; x: number; width: number; title: number }) {
  const room = Math.max(0, (width - title) / 2);
  return Math.max(-room, Math.min(room, header / 2 - (x + width / 2)));
}
