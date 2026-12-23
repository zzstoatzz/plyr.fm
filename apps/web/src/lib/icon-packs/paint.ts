import { drawnBox, inkOf, matchAccent, unlit } from '@plyr/next-core/icon-pack-pixels';
import { ICON_SWITCHES, doodleImage, doodleOriginal, isFresh, type Doodle, type FreshDoodle } from '@plyr/next-core/icon-packs';
import type { SwappableIcon } from '@plyr/next-core/icons';
import type { Painted } from './worn.svelte';

/** big enough for the play button on a dense phone screen */
const SIZE = 128;

export type Colors = { iconColors: 'accent' | 'drawn'; accent: string };
export type Picture = Pick<Doodle, 'did' | 'image'> | FreshDoodle;

async function open(src: string): Promise<ImageBitmap> {
	const response = await fetch(src);
	if (!response.ok) throw new Error(`drawing ${response.status}`);
	return createImageBitmap(await response.blob());
}

function sheet(width: number, height: number) {
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext('2d', { willReadFrequently: true });
	if (!context) throw new Error('no canvas');
	context.imageSmoothingQuality = 'high';
	return context;
}

/** the drawing without the empty paper around it, centered in a square; null for a blank one */
async function trimmed(picture: Picture): Promise<ImageData | null> {
	const image = isFresh(picture as FreshDoodle)
		? await open(`data:image/png;base64,${(picture as FreshDoodle).png}`)
		: await openDoodle(picture as Doodle);
	const whole = sheet(image.width, image.height);
	whole.drawImage(image, 0, 0);
	const box = drawnBox(whole.getImageData(0, 0, image.width, image.height));
	if (!box) return null;
	const scale = SIZE / Math.max(box.width, box.height);
	const width = box.width * scale, height = box.height * scale;
	const icon = sheet(SIZE, SIZE);
	icon.drawImage(image, box.x, box.y, box.width, box.height, (SIZE - width) / 2, (SIZE - height) / 2, width, height);
	return icon.getImageData(0, 0, SIZE, SIZE);
}

async function openDoodle({ did, image }: Pick<Doodle, 'did' | 'image'>) {
	try { return await open(doodleImage(did, image)); }
	catch { return open(await doodleOriginal(did, image)); }
}

const cut = new Map<string, Promise<ImageData | null>>();
/** each drawing is fetched and trimmed once, however many colors it's shown in */
function drawingFor(picture: Picture) {
	const id = 'png' in picture ? picture.png : picture.image;
	let drawing = cut.get(id);
	if (!drawing) {
		cut.set(id, drawing = trimmed(picture));
		drawing.catch(() => cut.delete(id));
	}
	return drawing;
}

function url(pixels: { data: Uint8ClampedArray }): string {
	const icon = sheet(SIZE, SIZE);
	icon.putImageData(new ImageData(new Uint8ClampedArray(pixels.data), SIZE, SIZE), 0, 0);
	// a painted set is over a megabyte as png; Safari can't write webp and hands back png
	return icon.canvas.toDataURL('image/webp', 0.92);
}

export async function paint(picture: Picture, slot: SwappableIcon | undefined, { iconColors, accent }: Colors): Promise<Painted | null> {
	const drawing = await drawingFor(picture);
	if (!drawing) return null;
	const ink = inkOf(drawing);
	if (ink === 'plain' || (ink === 'color' && iconColors === 'accent')) return { src: url(drawing), shape: true };
	return {
		src: url(iconColors === 'accent' ? matchAccent(drawing, accent) : drawing), shape: false,
		...(slot && ICON_SWITCHES.includes(slot) ? { off: url(unlit(drawing)) } : {})
	};
}
