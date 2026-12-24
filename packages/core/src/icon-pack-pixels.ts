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

/** gray enough to see on a light page and a dark one */
const OFF = toLab(142, 141, 136);

/** A switch that is off: the drawing with the color taken out. */
export function unlit(pixels: Pixels): Pixels {
	return repaint(pixels, color => {
		const ink = colored(color);
		// even a pale ink gives up all its color; only how dark it is stays
		return [color[0] * (1 - ink) + OFF[0] * ink, OFF[1], OFF[2]];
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

/** How much of each old pixel goes into each new one along one side: where to start, and the shares. */
function shares(start: number, step: number, size: number, limit: number): { from: number; parts: number[] }[] {
	// a new pixel is as wide as the ones it covers, or reaches its neighbors when the drawing grows
	const reach = Math.max(step, 1);
	return Array.from({ length: size }, (_, at) => {
		const middle = start + (at + 0.5) * step, low = middle - reach / 2, high = middle + reach / 2;
		const from = Math.max(0, Math.floor(low)), parts: number[] = [];
		for (let old = from; old < Math.min(limit, high); old++) parts.push((Math.min(high, old + 1) - Math.max(low, old)) / reach);
		return { from, parts };
	});
}

/**
 * The drawing without the empty paper around it, centered in a square `size` wide; null for a blank one.
 * For apps without a canvas to do it. One side at a time, since phones run this without a compiler.
 */
export function fitted(pixels: Pixels, size: number): Pixels | null {
	const box = drawnBox(pixels);
	if (!box) return null;
	const { data: old, width, height } = pixels;
	const step = Math.max(box.width, box.height) / size;
	const columns = shares(box.x + (box.width - size * step) / 2, step, size, width);
	const rows = shares(box.y + (box.height - size * step) / 2, step, size, height);
	// colors count for as much as they are solid, so edges don't pick up the color of empty paper
	const wide = new Float32Array(size * box.height * 4);
	for (let y = 0, to = 0; y < box.height; y++) for (let x = 0; x < size; x++, to += 4) {
		const { from, parts } = columns[x];
		let red = 0, green = 0, blue = 0, solid = 0, at = ((y + box.y) * width + from) * 4;
		for (let part = 0; part < parts.length; part++, at += 4) {
			const share = old[at + 3] * parts[part];
			if (!share) continue;
			red += old[at] * share; green += old[at + 1] * share; blue += old[at + 2] * share; solid += share;
		}
		wide[to] = red; wide[to + 1] = green; wide[to + 2] = blue; wide[to + 3] = solid;
	}
	const data = new Uint8ClampedArray(size * size * 4);
	for (let y = 0, to = 0; y < size; y++) {
		const { from, parts } = rows[y];
		for (let x = 0; x < size; x++, to += 4) {
			let red = 0, green = 0, blue = 0, solid = 0;
			for (let part = 0; part < parts.length; part++) {
				const row = from + part - box.y;
				if (row < 0 || row >= box.height) continue;
				const at = (row * size + x) * 4, share = parts[part];
				red += wide[at] * share; green += wide[at + 1] * share; blue += wide[at + 2] * share; solid += wide[at + 3] * share;
			}
			if (!solid) continue;
			data[to] = red / solid; data[to + 1] = green / solid; data[to + 2] = blue / solid; data[to + 3] = solid;
		}
	}
	return { data, width: size, height: size };
}
