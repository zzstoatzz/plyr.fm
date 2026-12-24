/** What an app does to a drawing's pixels before it stands in for an icon. Plain RGBA bytes in, so both clients share it. */

export type Pixels = { data: Uint8ClampedArray; width: number; height: number };
type Lab = [number, number, number];

const linear = (c: number) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
const gamma = (c: number) => c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
const byte = (c: number) => Math.round(gamma(Math.min(1, Math.max(0, c))) * 255);
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

function toLab(red: number, green: number, blue: number): Lab {
	const r = linear(red / 255), g = linear(green / 255), b = linear(blue / 255);
	const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
	const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
	const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
	return [
		0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
		1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
		0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
	];
}

function toRgb([L, a, b]: Lab): Lab {
	const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
	const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
	const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
	return [
		byte(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
		byte(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
		byte(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
	];
}

/** the same work once per color: a drawing holds a handful of inks and their edges */
function repaint(pixels: Pixels, paint: (color: Lab) => Lab): Pixels {
	const data = new Uint8ClampedArray(pixels.data);
	const seen = new Map<number, Lab>();
	for (let at = 0; at < data.length; at += 4) {
		if (!data[at + 3]) continue;
		const key = data[at] << 16 | data[at + 1] << 8 | data[at + 2];
		let color = seen.get(key);
		if (!color) seen.set(key, color = toRgb(paint(toLab(data[at], data[at + 1], data[at + 2]))));
		data.set(color, at);
	}
	return { ...pixels, data };
}

/** 0 for paper, black and gray, 1 for an ink with color in it */
const colored = ([, a, b]: Lab) => clamp((Math.hypot(a, b) - 0.045) / 0.05, 0, 1);

/** Every ink becomes a shade of `accent`, as light or dark next to the others as it was drawn. Outlines and paper stay. */
export function matchAccent(pixels: Pixels, accent: string): Pixels {
	const [light, a, b] = toLab(...[1, 3, 5].map(at => parseInt(accent.slice(at, at + 2), 16)) as Lab);
	const strength = Math.hypot(a, b);
	// a gray accent has no hue to lean towards
	const hue = strength < 0.01 ? [0, 0] : [a / strength, b / strength];
	const chroma = Math.min(strength, 0.16);
	return repaint(pixels, color => {
		const ink = colored(color);
		const at = (from: number, to: number) => from * (1 - ink) + to * ink;
		return [at(color[0], clamp(light + (color[0] - 0.8) * 1.1, 0, 0.97)), at(color[1], hue[0] * chroma), at(color[2], hue[1] * chroma)];
	});
}

const PAPER = toLab(219, 217, 209);

/** A switch that is off: the drawing with the color taken out. */
export function unlit(pixels: Pixels): Pixels {
	return repaint(pixels, color => {
		const ink = colored(color);
		return color.map((value, at) => value * (1 - ink) + PAPER[at] * ink) as Lab;
	});
}

export type Ink = 'many' | 'plain' | 'color';

/** `plain`: drawn in one black, white or gray ink. `color`: one ink with color in it. Either is a shape an app can paint like its own icons. */
export function inkOf({ data }: Pixels): Ink {
	const sum = [0, 0, 0];
	let weight = 0;
	for (let at = 0; at < data.length; at += 4) {
		const alpha = data[at + 3];
		weight += alpha;
		for (let part = 0; part < 3; part++) sum[part] += data[at + part] * alpha;
	}
	if (!weight) return 'plain';
	const mean = sum.map(value => value / weight) as Lab;
	let stray = 0;
	for (let at = 0; at < data.length; at += 4) {
		const off = Math.max(Math.abs(data[at] - mean[0]), Math.abs(data[at + 1] - mean[1]), Math.abs(data[at + 2] - mean[2]));
		if (off > 24) stray += data[at + 3];
	}
	if (stray > weight * 0.02) return 'many';
	return colored(toLab(...mean)) > 0 ? 'color' : 'plain';
}

/** The box a drawing fills, without the empty paper around it; null when nothing is drawn. */
export function drawnBox({ data, width, height }: Pixels): { x: number; y: number; width: number; height: number } | null {
	let left = width, top = height, right = -1, bottom = -1;
	for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
		if (data[(y * width + x) * 4 + 3] <= 8) continue;
		if (x < left) left = x;
		if (x > right) right = x;
		if (y < top) top = y;
		bottom = y;
	}
	return right < 0 ? null : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}
