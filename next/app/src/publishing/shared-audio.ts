import { useEffect, useRef } from 'react';
import { randomUUID } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import { useIncomingShare } from 'expo-sharing';
import type { MediaFile } from '../pds';

const isAudio = (payload: { contentType?: string | null; contentMimeType?: string | null }) => payload.contentType === 'audio' || !!payload.contentMimeType?.startsWith('audio/');

/** Hands audio shared into the app (Voice Memos, Files) to `receive`, every file of one share at once. */
export function useSharedAudio(receive: (files: MediaFile[]) => void, fail: (message: string) => void) {
  const { resolvedSharedPayloads, clearSharedPayloads } = useIncomingShare();
  const latest = useRef({ receive, fail });
  latest.current = { receive, fail };
  useEffect(() => {
    const shared = resolvedSharedPayloads.filter(payload => payload.contentUri && isAudio(payload));
    if (!shared.length) return;
    try {
      const directory = new Directory(Paths.cache, 'plyr-shared');
      if (!directory.exists) directory.create();
      const files = shared.map(payload => {
        const source = new File(payload.contentUri!);
        const name = payload.originalName ?? source.name;
        const extension = name.split('.').at(-1)?.toLowerCase().replace(/[^a-z0-9]/g, '') || 'm4a';
        // Memo titles carry quotes and other characters; an ASCII name keeps the copy's URI unambiguous.
        const copy = new File(directory, `${randomUUID()}.${extension}`);
        source.copySync(copy);
        if (!copy.exists || !copy.size) throw new Error('empty copy');
        return { name, uri: copy.uri, type: payload.contentMimeType ?? copy.type, size: copy.size, arrayBuffer: () => copy.arrayBuffer() } satisfies MediaFile;
      });
      latest.current.receive(files);
    } catch {
      latest.current.fail(shared.length > 1 ? 'the shared files could not be read. try sharing them again.' : 'the shared file could not be read. try sharing it again.');
    } finally { clearSharedPayloads(); }
  }, [resolvedSharedPayloads, clearSharedPayloads]);
}

/** Name of shared audio still waiting for an account to upload it, without taking it. */
export function usePendingSharedAudio(): string | undefined {
  const { sharedPayloads } = useIncomingShare();
  const shared = sharedPayloads.filter(payload => payload.shareType === 'audio' || payload.mimeType?.startsWith('audio/'));
  if (shared.length > 1) return `${shared.length} recordings`;
  return shared[0] ? decodeURIComponent(shared[0].value.split('/').at(-1) ?? '') || 'shared audio' : undefined;
}

// several shared files become an album: the upload page passes them here and opens the album screen
let forAlbum: MediaFile[] = [];
const albumListeners = new Set<() => void>();

export function shareIntoAlbum(files: MediaFile[]) {
  forAlbum = files;
  for (const listener of albumListeners) listener();
}

/** Calls `take` with files shared for an album, now if some are waiting and on every later share. */
export function takeSharedAlbumFiles(take: (files: MediaFile[]) => void) {
  const deliver = () => { if (!forAlbum.length) return; const files = forAlbum; forAlbum = []; take(files); };
  albumListeners.add(deliver);
  deliver();
  return () => { albumListeners.delete(deliver); };
}
