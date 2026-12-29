// @ts-nocheck: plain JS in the edge worker's bundle; tests/link-cards.test.ts covers it
// What the picture on a pasted link looks like, as SVG. No words in it: every app writes the title itself. The art
// is whole and in front, on a blur of itself, and the play button wears the color of whoever's page it is.
// edge/draw.js loads the pictures and turns this into a JPEG.

export const WIDTH = 1200, HEIGHT = 630;
/** plyr.fm's own color on dark, for people who never picked one (`--accent` in src/app.css) */
export const BLUE = '#6a9fff';
const INK = '#0a0a0a', LOGO = '#3a7dff';
const PLAY = 'M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z';

const rgb = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
/** `share` of `color` over the dark every card starts from */
const tint = (color, share) => '#' + rgb(color).map((part, at) => Math.round(part * share + rgb(INK)[at] * (1 - share)).toString(16).padStart(2, '0')).join('');
const luminance = (hex) => rgb(hex).map((part) => part / 255).map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4)).reduce((sum, part, at) => sum + part * [0.2126, 0.7152, 0.0722][at], 0);
/** black or white, whichever reads better on `hex` */
export const inkOn = (hex) => ((luminance(hex) + 0.05) / (luminance(INK) + 0.05) >= 1.05 / (luminance(hex) + 0.05) ? INK : '#ffffff');

const picture = (src, x, y, width, height, fit = 'slice') => `<image href="${src}" x="${x}" y="${y}" width="${width}" height="${height}" preserveAspectRatio="xMidYMid ${fit}"/>`;
const fill = (color) => `<rect width="${WIDTH}" height="${HEIGHT}" fill="${color}"/>`;

/** the rings of plyr.fm's logo */
const rings = (color, cx, cy, scale, count = 4) =>
  [30.5, 58.5, 98.5, 136.5, 190, 256, 334, 424, 526].slice(0, count).map((radius, at) => at
    ? `<circle cx="${cx}" cy="${cy}" r="${radius * scale}" fill="none" stroke="${color}" stroke-width="${(at === 3 ? 6 : 2.4) * scale}" opacity="${at > 3 ? 0.62 - (at - 4) * 0.11 : 1}"/>`
    : `<circle cx="${cx}" cy="${cy}" r="${radius * scale}" fill="${color}"/>`).join('');
const wideRings = (color) => rings(color, WIDTH / 2, HEIGHT / 2, 1.25, 9);

/** How loud each of `count` stretches of a track is, 0.1 to 1, from getTrackWaveform's levels (four bands a frame). */
export function loudness(levels, count) {
  const frames = Math.floor(levels.length / 4);
  if (!frames) return null;
  const heard = Array.from({ length: count }, (_, at) => {
    const from = Math.min(frames - 1, Math.floor((at * frames) / count)), to = Math.max(from + 1, Math.floor(((at + 1) * frames) / count));
    let sum = 0;
    for (let byte = from * 4; byte < to * 4; byte++) sum += levels[byte];
    return sum / ((to - from) * 4);
  });
  // most tracks are loud nearly all the way through, so the quiet end is stretched until the shape shows
  const sorted = [...heard].sort((a, b) => a - b), top = sorted[count - 1];
  const floor = Math.min(sorted[Math.floor(count * 0.04)] * 0.8, sorted[Math.floor(count * 0.35)] * 0.75);
  return heard.map((level) => 0.1 + 0.9 * Math.min(1, Math.max(0, (level - floor) / Math.max(1, top - floor))) ** 1.7);
}

const bars = (heights, color, x, y, width, height) => {
  const step = width / heights.length, bar = step * 0.56;
  return heights.map((share, at) => {
    const tall = Math.max(bar, share * height);
    return `<rect x="${x + at * step + step * 0.22}" y="${y + (height - tall) / 2}" width="${bar}" height="${tall}" rx="${bar / 2}" fill="${color}"/>`;
  }).join('');
};

/** what stands in a cover's place: the track's own shape, or the rings until its sound has been measured */
function tile(levels, color, x, y, size) {
  const heights = levels && loudness(levels, 15);
  return `<rect x="${x}" y="${y}" width="${size}" height="${size}" fill="${tint(color, 0.26)}"/>`
    + (heights ? bars(heights, color, x + size * 0.1, y + size * 0.22, size * 0.8, size * 0.56) : rings(color, x + size / 2, y + size / 2, size / 400));
}

/** one cover or face: never cropped, except to the square or circle it has everywhere on plyr.fm */
function piece({ src, ratio = 1, levels }, { color, cx, cy, size, round = false, square = round, dim = 0 }, id) {
  const shape = src && !square ? ratio : 1;
  const width = shape >= 1 ? size : size * shape, height = shape >= 1 ? size / shape : size, x = cx - width / 2, y = cy - height / 2;
  const rect = (rest) => `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${round ? width / 2 : size * 0.045}" ${rest}/>`;
  return `<clipPath id="${id}">${rect('')}</clipPath>${rect('fill="#141414" filter="url(#shadow)"')}<g clip-path="url(#${id})">${src ? picture(src, x, y, width, height) : tile(levels, color, x, y, size)}${dim ? rect(`fill="#000" opacity="${dim}"`) : ''}</g>`;
}

/** what was shared in front, what's inside it peeking out behind */
function stack({ front, behind = [], round, size = 510 }, color) {
  const places = [[-330, 0.74, 0.12], [330, 0.74, 0.12], [-545, 0.56, 0.3], [545, 0.56, 0.3]];
  const back = behind.slice(0, places.length).map((one, at) => piece(one, { color, cx: WIDTH / 2 + places[at][0], cy: HEIGHT / 2, size: 510 * places[at][1], dim: places[at][2], square: true }, `behind${at}`));
  return back.reverse().join('') + piece(front, { color, cx: WIDTH / 2, cy: HEIGHT / 2, size, round }, 'front');
}

/** someone's face and the seat next to it */
const seats = ({ face }, color) => piece(face, { color, cx: 425, cy: HEIGHT / 2, size: 330, round: true }, 'face')
  + `<circle cx="775" cy="${HEIGHT / 2}" r="160" fill="${color}" fill-opacity=".28" stroke="#fff" stroke-width="7" stroke-dasharray="26 20.8" stroke-linecap="round"/><path d="M775 265v100M725 315h100" stroke="#fff" stroke-width="11" stroke-linecap="round"/>`;

/** the radio's dial with its needle at one station, or every station lit */
function dial({ at, stations }, color) {
  const left = 90, step = (WIDTH - left * 2) / Math.max(1, stations - 1), ticks = 15;
  let marks = '';
  for (let tick = 0; tick <= (stations - 1) * ticks; tick++) {
    const x = left + (tick * step) / ticks, station = tick % ticks === 0;
    marks += `<rect x="${x - 3}" y="${station ? 253 : 289}" width="6" height="${station ? 124 : 52}" rx="3" fill="#fff" opacity="${station ? 0.5 : 0.2}"/>`;
    if (station && at === null) marks += `<rect x="${x - 7}" y="195" width="14" height="240" rx="7" fill="${color}"/>`;
  }
  if (at === null) return marks;
  const x = left + at * step;
  return `${marks}<rect x="${x - 34}" y="75" width="68" height="480" rx="34" fill="${color}" opacity=".16"/><rect x="${x - 7}" y="95" width="14" height="440" rx="7" fill="${color}"/>`;
}

const icons = ({ drawings }) => drawings.map((src, at) => picture(src, 130 + (at % 5) * 200, 75 + Math.floor(at / 5) * 170, 130, 130, 'meet')).join('');

/** in the color of whoever's page it is, or drawn like the rest of the icon pack they wear */
function playButton(color, drawing) {
  const size = 104, cx = WIDTH - 44 - size / 2, cy = HEIGHT - 44 - size / 2;
  return `<circle cx="${cx}" cy="${cy}" r="${size / 2}" fill="${drawing ? '#e8e8e8' : color}" filter="url(#shadow)"/>`
    + (drawing ? picture(drawing, cx - 27, cy - 27, 54, 54, 'meet') : `<path d="${PLAY}" fill="${inkOn(color)}" transform="translate(${cx - 25} ${cy - 25}) scale(${50 / 24})"/>`);
}

const svg = (width, height, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${WIDTH} ${HEIGHT}">${body}</svg>`;

/** A cover blurred until only its colors are left. Drawn small, since a blur this wide costs too much at full size. */
export const backdropSvg = (src) => svg(150, 79, `<defs><filter id="blur" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="70"/></filter></defs><g filter="url(#blur)">${picture(src, -120, -120, WIDTH + 240, HEIGHT + 240)}</g>`);

/**
 * The card for a picture whose images are loaded: `{ src, ratio }` for a cover or face, `{ levels }` for a track without
 * one. `backdrop` is backdropSvg's result; without it the card sits on the accent color.
 */
export function cardSvg({ scene, accent = BLUE, backdrop, play, drawing }) {
  const shown = {
    stack: () => stack(scene, accent),
    wave: () => {
      const heights = scene.levels && loudness(scene.levels, 48);
      return (heights ? bars(heights, accent, 60, 105, WIDTH - 120, 330) : wideRings(accent)) + piece(scene.face, { color: accent, cx: 96, cy: HEIGHT - 96, size: 104, round: true }, 'face');
    },
    seats: () => seats(scene, accent),
    dial: () => dial(scene, accent),
    icons: () => icons(scene),
    rings: () => wideRings(scene.logo ? LOGO : accent)
  }[scene.kind]();
  const ground = backdrop
    ? `<image href="${backdrop}" width="${WIDTH}" height="${HEIGHT}" preserveAspectRatio="none"/><rect width="${WIDTH}" height="${HEIGHT}" fill="${INK}" opacity=".38"/>`
    : fill(scene.logo || scene.kind === 'icons' ? INK : tint(accent, 0.2));
  return svg(WIDTH, HEIGHT, `<defs><filter id="shadow" x="-30%" y="-30%" width="160%" height="170%"><feDropShadow dx="0" dy="14" stdDeviation="22" flood-color="#000" flood-opacity=".42"/></filter></defs>${ground}${shown}${play ? playButton(accent, drawing) : ''}`);
}
