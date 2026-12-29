type Color = [number, number, number];

const SIDE = 384;
/** What's inside the glass: their picture, or a letter for the marble's own streaks to show around. Also the color it gives the glass. */
export function drawPicture(from: HTMLImageElement | string, fallback: Color): [HTMLCanvasElement, Color, boolean] {
	const canvas = document.createElement('canvas'); canvas.width = canvas.height = SIDE;
	const on = canvas.getContext('2d', { willReadFrequently: true })!;
	if (typeof from === 'string') {
		on.fillStyle = '#fff'; on.font = `700 ${SIDE * 0.46}px system-ui, sans-serif`; on.textAlign = 'center'; on.textBaseline = 'middle';
		on.fillText(from, SIDE / 2, SIDE * 0.53);
		return [canvas, fallback, true];
	}
	const { naturalWidth: wide, naturalHeight: high } = from, side = Math.min(wide, high);
	on.drawImage(from, (wide - side) / 2, (high - side) / 2, side, side, 0, 0, SIDE, SIDE);
	const { data } = on.getImageData(0, 0, SIDE, SIDE), sum = [0, 0, 0];
	for (let at = 0; at < data.length; at += 4 * 97) {
		const [r, g, b] = [data[at], data[at + 1], data[at + 2]], weight = Math.max(r, g, b) - Math.min(r, g, b) + 6;
		sum[0] += r * weight; sum[1] += g * weight; sum[2] += b * weight;
	}
	// squared: roughly how much light it is, which also makes it a purer color
	const most = Math.max(...sum) || 1;
	return [canvas, sum.map(part => 0.03 + 0.77 * (part / most) ** 2.8) as Color, false];
}

const SHARP = 2;
/** A name to lay over a marble, at most `widest` px, and how big it came out. */
export function drawName(name: string, widest: number): [HTMLCanvasElement, number, number] {
	const canvas = document.createElement('canvas'), size = Math.round(Math.min(17, Math.max(11, widest / 9))), font = `650 ${size}px system-ui, sans-serif`;
	let on = canvas.getContext('2d')!; on.font = font;
	const fits = (text: string) => on.measureText(text).width <= widest;
	let text = name;
	if (!fits(text)) { const letters = [...text]; do letters.pop(); while (letters.length > 1 && !fits(`${letters.join('').trimEnd()}…`)); text = `${letters.join('').trimEnd()}…`; }
	const width = Math.ceil(on.measureText(text).width) + size * 2, height = size * 2.4;
	canvas.width = Math.ceil(width * SHARP); canvas.height = Math.ceil(height * SHARP);
	on = canvas.getContext('2d')!; on.scale(SHARP, SHARP); on.font = font; on.textAlign = 'center'; on.textBaseline = 'middle'; on.fillStyle = '#fff';
	// readable on any picture: a tight dark edge, then a soft one
	for (const [blur, dark] of [[size * 0.9, 0.75], [size * 0.5, 0.7], [2, 0.8]]) { on.shadowColor = `rgb(5 6 12 / ${dark})`; on.shadowBlur = blur * SHARP; on.fillText(text, width / 2, height / 2); }
	return [canvas, width, height];
}
