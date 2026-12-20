import { useEffect } from 'react';
import { View } from 'react-native';
import { useAuth } from '../auth';
import { trackIdFromUri } from '@plyr/next-core/api';
import { Action } from '../controls';
import { guardLeave } from './leave-guard';
import { phaseWord, uploadPillItems } from '@plyr/next-core/publishing/upload-pill';
import { useAppearance } from '../appearance';
import { Text } from '../Text';
import { uploadQueue, useUploadQueue } from './upload-queue';
import { endOrphanedUploadActivities } from './upload-activity';
import { finishAlbumUpload } from './album-uploads';
import { getAuth } from '../auth-state';

/** Mounted once at the root: resumes saved uploads for the signed-in account and guards the tab while one runs. */
export function UploadQueueHost() {
  const auth = useAuth();
  useEffect(() => guardLeave(uploadQueue.active), []);
  useEffect(() => endOrphanedUploadActivities(), []);
  // an album uploading from new album is made as soon as its last track is done, wherever the app is
  useEffect(() => {
    if (!auth.did) return;
    const finish = () => { void finishAlbumUpload(getAuth()).catch(() => undefined); };
    finish();
    return uploadQueue.subscribe(finish);
  }, [auth.did, auth.rpc]);
  useEffect(() => { if (auth.did && auth.uploadStorage) void uploadQueue.resume(auth.did).catch(() => undefined); }, [auth.did, auth.uploadStorage]);
  return null;
}

export function UploadQueueList({ onEdit }: { onEdit?: (id: string) => void }) {
  const did = useAuth().did;
  const theme = useAppearance();
  const jobs = useUploadQueue().filter(job => job.owner === did);
  if (!jobs.length) return null;
  const items = uploadPillItems(jobs);
  const text = { fontFamily: theme.fontFamily, fontSize: 15 * theme.scale };
  return <View>
    {jobs.map((job, index) => {
      const item = items[index];
      return <View key={job.id} accessible accessibilityLabel={item.detail} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, borderBottomWidth: 1, borderBottomColor: theme.dark ? '#ffffff14' : '#0000000f' }}>
        <Text numberOfLines={1} style={[text, { flex: 1, color: item.state === 'waiting' ? theme.muted : theme.text }]}>{job.title}</Text>
        {item.state === 'problem' ? <Text style={[text, { color: theme.dark ? '#f2c078' : '#a35f00' }]}>{item.reason}</Text>
          : <Text style={[text, { color: item.state === 'done' ? theme.accent : theme.muted, fontVariant: ['tabular-nums'] }]}>{phaseWord(job)}</Text>}
        {uploadQueue.retryable(job.id) && <Action label="Try again" onPress={() => void uploadQueue.retry(job.id).catch(() => undefined)} />}
        {onEdit && uploadQueue.editable(job.id) && <Action label="Fix" onPress={() => onEdit(job.id)} />}
        {uploadQueue.stoppable(job.id) && <Action label="Stop" onPress={() => void uploadQueue.stop([job.id]).catch(() => undefined)} />}
        {job.phase === 'done' && job.uri && <Action label="Open" href={`/track/${trackIdFromUri(job.uri)}`} />}
      </View>;
    })}
  </View>;
}
