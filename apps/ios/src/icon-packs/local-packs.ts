import { Directory, File, Paths } from 'expo-file-system';
import type { LocalPack } from '@plyr/next-core/icon-pack-wearing';

// packs nobody else has seen live on this phone, drawings and all, a file each
function folder() {
  const kept = new Directory(Paths.document, 'icon-packs');
  if (!kept.exists) kept.create();
  return kept;
}
const fileOf = (id: string) => new File(folder(), `${id.slice('draft:'.length)}.json`);
const read = (file: File) => JSON.parse(file.textSync()) as LocalPack;

/** newest first; a file that can't be read is left out */
export async function localPacks(): Promise<LocalPack[]> {
  return folder().list().flatMap(file => {
    try { return file instanceof File ? [read(file)] : []; } catch { return []; }
  }).sort((a, b) => b.id.localeCompare(a.id));
}
export async function localPack(id: string): Promise<LocalPack | undefined> {
  const file = fileOf(id);
  return file.exists ? read(file) : undefined;
}
// written whole before the next change is taken, so quick changes can't land out of order
export function keepLocalPack(pack: LocalPack) { fileOf(pack.id).writeSync(JSON.stringify(pack)); }
export function dropLocalPack(id: string) {
  const file = fileOf(id);
  if (file.exists) file.delete();
}
