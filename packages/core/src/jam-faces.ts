/** Room under each face for a name. */
export const FACE_NAME = 30;
const BIGGEST = 420;

/** Where `all` round faces go so they fill the room: one size for everyone, as big as fits, each spot its face's middle. */
export function faceSpots(all: number, width: number, height: number) {
  let best = { across: 1, size: 0 };
  for (let across = 1; across <= all; across++) {
    const gap = width / across > 150 ? 0.86 : 0.88;
    const size = Math.min(width / across * gap, height / Math.ceil(all / across) * 0.93 - FACE_NAME, BIGGEST);
    if (size > best.size) best = { across, size };
  }
  const rows = Math.ceil(all / best.across);
  // rows as even as they go, the longer ones at the bottom: 7 is 3 and 4, not 4 and 3 or 5 and 2
  const short = Math.floor(all / rows), long = all % rows;
  const wide = Math.min(width / best.across, best.size * 1.24), tall = Math.min(height / rows, (best.size + FACE_NAME) * 1.14);
  const spots: { x: number; y: number }[] = [];
  for (let row = 0; row < rows; row++) {
    const count = short + (row >= rows - long ? 1 : 0);
    for (let at = 0; at < count; at++) spots.push({ x: width / 2 + (at - (count - 1) / 2) * wide, y: height / 2 + (row - (rows - 1) / 2) * tall });
  }
  return { size: best.size, spots };
}

type Color = [number, number, number];

/** A color of their own for someone without a picture, always the same one. */
export function colorOf(did: string): Color {
  let sum = 0;
  for (const letter of did) sum = (sum * 31 + letter.charCodeAt(0)) % 360;
  const part = (offset: number) => { const at = (offset + sum / 30) % 12; return (0.5 - 0.45 * Math.max(-1, Math.min(at - 3, 9 - at, 1))) ** 1.6; };
  return [part(0), part(8), part(4)];
}

/** That color behind a white letter, as red, green and blue out of 255. */
export const faceTint = (did: string) => colorOf(did).map(part => Math.round(70 + part ** 0.45 * 95)) as Color;
