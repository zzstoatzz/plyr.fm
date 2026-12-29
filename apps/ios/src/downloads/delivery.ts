import { PlainError } from '@plyr/next-core/plain-error';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { isAvailableAsync, shareAsync } from 'expo-sharing';
import { randomUUID } from 'expo-crypto';
import { writeAudio } from '../audio-to-file';
import { MAX_BUFFERED_DOWNLOAD_BYTES, type PreparedDownload, type ProtectedDownload } from './model';
import { shareOpen } from '../share-open';

async function writeProtected(download: ProtectedDownload, file: File, signal: AbortSignal): Promise<void> {
  if (download.sizeBytes > MAX_BUFFERED_DOWNLOAD_BYTES) throw new Error('invalid protected audio length');
  const response = await download.open();
  if (!response.ok || !response.body) throw new PlainError('the audio could not be downloaded. try again.');
  await writeAudio(response, download.sizeBytes, () => { file.create(); return file.open(FileMode.WriteOnly); }, () => { signal.throwIfAborted(); download.guard(); });
  download.guard();
}

export async function saveDownload(download: PreparedDownload, signal: AbortSignal): Promise<void> {
  if (!(await isAvailableAsync())) throw new PlainError('saving files is unavailable on this device.');
  signal.throwIfAborted();
  const directory = new Directory(Paths.cache, `plyr-download-${randomUUID()}`);
  directory.create();
  try {
    download.begin?.();
    const file = new File(directory, download.filename);
    if (download.kind === 'protected') await writeProtected(download, file, signal);
    else await File.downloadFileAsync(download.source, file, { signal });
    signal.throwIfAborted();
    download.guard?.();
    if (!file.size) throw new PlainError('the audio file is empty.');
    await shareOpen.during(() => shareAsync(file.uri, { mimeType: download.mime, dialogTitle: 'save audio' }));
  } finally { if (directory.exists) directory.delete(); }
}
