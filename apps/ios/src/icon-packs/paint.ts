import { convertIndexedToRgb, decode, encode } from 'fast-png';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { fitted, type Pixels } from '@plyr/next-core/icon-pack-pixels';
import { painter, type Picture } from '@plyr/next-core/icon-pack-wearing';
import { doodleImage, doodleOriginal } from '@plyr/next-core/icon-packs';

/** big enough for the play button at three pixels a point */
const SIZE = 128;

async function download(src: string): Promise<Uint8Array> {
  const response = await fetch(src);
  if (!response.ok) throw new Error(`drawing ${response.status}`);
  if (response.headers.get('content-type') !== 'image/png') throw new Error('not a png');
  return new Uint8Array(await response.arrayBuffer());
}

const bytes = (base64: string) => Uint8Array.from(atob(base64), char => char.charCodeAt(0));

/** The drawing as its maker saved it, made small by the phone itself. doodl sends a JPEG, which can't be opened here, for a drawing that covers its paper. */
async function shrunk(src: string): Promise<Uint8Array> {
  const image = await ImageManipulator.manipulate(src).resize({ width: 256 }).renderAsync();
  const { base64 } = await image.saveAsync({ format: SaveFormat.PNG, base64: true });
  if (!base64) throw new Error('no picture');
  return bytes(base64);
}

function open(png: Uint8Array): Pixels {
  const image = decode(png);
  const from = image.palette ? convertIndexedToRgb(image) : image.data;
  const { width, height } = image;
  const parts = from.length / (width * height), whole = image.depth === 16 ? 257 : 1;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let at = 0; at < width * height; at++) {
    const color = parts > 2 ? [0, 1, 2] : [0, 0, 0];
    for (let part = 0; part < 3; part++) data[at * 4 + part] = from[at * parts + color[part]] / whole;
    data[at * 4 + 3] = parts % 2 ? 255 : from[at * parts + parts - 1] / whole;
  }
  return { data, width, height };
}

let line = Promise.resolve();
/** Painting holds up everything else on the phone, so drawings go one at a time, with room for taps and scrolling after each. */
const turn = () => line = line.then(() => new Promise(resolve => { setTimeout(resolve, 8); }));

async function trimmed(picture: Picture): Promise<Pixels | null> {
  if ('png' in picture) return fitted(open(bytes(picture.png)), SIZE);
  const { did, image } = picture;
  const png = await download(doodleImage(did, image)).catch(async () => shrunk(await doodleOriginal(did, image)));
  await turn();
  return fitted(open(png), SIZE);
}

function url({ data, width, height }: Pixels): string {
  const png = encode({ data, width, height, channels: 4 });
  let text = '';
  for (let at = 0; at < png.length; at += 4096) text += String.fromCharCode(...png.subarray(at, at + 4096));
  return `data:image/png;base64,${btoa(text)}`;
}

export const paint = painter(trimmed, url, turn);
