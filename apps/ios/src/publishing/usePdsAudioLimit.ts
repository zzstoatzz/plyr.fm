import { useEffect, useState } from 'react';
import { pdsAudioLimit } from '@plyr/next-core/publishing/pds-limit';
import type { RepoRpc } from '@plyr/next-core/publishing/repo-rpc';
import { MAX_AUDIO_BYTES } from '@plyr/next-core/publishing/track-audio';

/** The most bytes a track's audio may take on this account's PDS, asked once a file is picked. */
export function usePdsAudioLimit(rpc: RepoRpc | null, picked: boolean) {
  const [limit, setLimit] = useState(MAX_AUDIO_BYTES);
  useEffect(() => {
    if (!rpc || !picked) return;
    let current = true;
    void pdsAudioLimit(rpc).then(value => { if (current) setLimit(value); });
    return () => { current = false; };
  }, [rpc, picked]);
  return limit;
}
