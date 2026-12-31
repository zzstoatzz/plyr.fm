import { clock } from '@plyr/next-core/chapters';
import { fileSize } from '@plyr/next-core/file-size';
import { PlainError, sayFailure } from '@plyr/next-core/plain-error';
import { pointAtVersion, readTrackVersions, type TrackVersion, type TrackVersions as Versions } from '@plyr/next-core/publishing/track-versions';
import { Directory, File, Paths } from 'expo-file-system';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useAppearance } from '../appearance';
import * as config from '../auth-config';
import type { Auth } from '../auth-state';
import { Action, Copy } from '../controls';
import { Clock } from '../icons';
import { createPds, type MediaFile } from '../pds';
import { PauseGlyph, PlayGlyph } from '../PlayerGlyph';
import { Sheet } from '../Sheet';
import { Text } from '../Text';
import { toast } from '../toast';
import { Chip, FieldError } from './UploadPieces';
import { uploadQueue, useUploadQueue } from './upload-queue';
import { useTrackPreview } from './use-track-preview';

/** The audio of a version that was a blob, as a file to replace the audio with. A PDS drops a blob nothing names. */
async function download(version: TrackVersion, title: string): Promise<MediaFile> {
  const directory = new Directory(Paths.cache, 'track-versions');
  directory.create({ intermediates: true, idempotent: true });
  const file = await File.downloadFileAsync(version.url, new File(directory, `${version.id}.${version.fileType}`), { idempotent: true })
    .catch(() => { throw new PlainError('could not read that version.'); });
  return { name: `${title}.${version.fileType}`, uri: file.uri, type: version.contentType ?? 'audio/mpeg', size: file.size, arrayBuffer: () => file.arrayBuffer() };
}

function when(ms: number) {
  const date = new Date(ms), year = date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' as const;
  return date.toLocaleString('en-US', { month: 'short', day: 'numeric', year, hour: 'numeric', minute: '2-digit' });
}
const facts = (version: TrackVersion) => [
  version.durationSeconds ? clock(version.durationSeconds) : undefined, version.fileType.toUpperCase(), version.sizeBytes ? fileSize(version.sizeBytes) : undefined
].filter(Boolean).join(' · ');

/** The audio a track of yours has had: hear an earlier one, put it back. Shows nothing until there is one. */
export function TrackVersions({ uri, title, cover, auth, disabled, onRestored }: {
  uri: string; title: string; cover?: string; auth: Auth; disabled: boolean;
  /** the track's record changed */ onRestored: (version: TrackVersion) => Promise<void>;
}) {
  const [kept, setKept] = useState<Versions>();
  const [open, setOpen] = useState(false);
  const [restoring, setRestoring] = useState<number>();
  /** one going back up in the background */
  const [job, setJob] = useState<{ id: string; version: TrackVersion }>();
  const [failure, setFailure] = useState('');
  const preview = useTrackPreview();
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const load = useCallback(async () => {
    if (!auth.agent || !auth.uploadStorage) return;
    // the list is an extra: the editor is whole without it
    const found = await readTrackVersions(config, auth.agent, uri).catch(() => undefined);
    if (live.current && found) setKept(found);
  }, [auth.agent, auth.uploadStorage, uri]);
  useEffect(() => { void load(); }, [load]);

  async function changed(version: TrackVersion) {
    await onRestored(version);
    await load();
  }
  const phase = useUploadQueue().find(item => item.id === job?.id)?.phase;
  const finish = useRef(changed);
  finish.current = changed;
  useEffect(() => {
    if (!job || phase !== 'done' && phase !== 'failed') return;
    setJob(undefined);
    // the upload has said how it went; a list that can't be read again is only out of date
    if (phase === 'done') void finish.current(job.version).catch(() => undefined);
  }, [job, phase]);

  function close() {
    if (restoring !== undefined) return;
    preview.stop();
    setFailure('');
    setOpen(false);
  }

  async function restore(version: TrackVersion) {
    if (restoring !== undefined || job || !auth.agent || !auth.did) return;
    setRestoring(version.id);
    setFailure('');
    preview.stop();
    try {
      const pointed = await pointAtVersion(version, auth.agent, auth.did);
      if (pointed) {
        await createPds(auth).replaceTrackAudio(uri, pointed);
        await changed(version);
      } else {
        const id = await uploadQueue.replaceAudio(uri, await download(version, title), title, cover);
        if (live.current) setJob({ id, version });
      }
      if (live.current) setOpen(false);
      toast.success(pointed ? `version ${version.number} is back.` : `putting version ${version.number} back. the track plays its current audio until it’s ready.`);
    } catch (error) {
      if (live.current) setFailure(sayFailure(error, 'could not put that version back.'));
    } finally { if (live.current) setRestoring(undefined); }
  }

  if (!kept || kept.versions.length < 2) return null;
  const problem = failure || (preview.error ? 'could not play that version.' : '');
  return <>
    <Chip icon={Clock} label={`${kept.versions.length} versions`} onPress={disabled ? undefined : () => setOpen(true)} />
    <Sheet title="versions" visible={open} close={close} notice={problem ? <FieldError>{problem}</FieldError> : undefined}>
      {kept.versions.map(version => <VersionRow key={version.id} version={version} playing={preview.current === String(version.id) && preview.playing}
        restoring={restoring === version.id} locked={restoring !== undefined || !!job}
        onPlay={() => { setFailure(''); preview.toggle(String(version.id), version.url); }} onRestore={() => void restore(version)} />)}
      <Copy>only you see this list. restoring keeps the link, likes and comments, and the audio you had stays here.{kept.usedBytes && kept.roomBytes
        ? ` the older versions of all your tracks take up ${fileSize(kept.usedBytes)} of ${fileSize(kept.roomBytes)}. past that, the oldest go.` : ''}</Copy>
    </Sheet>
  </>;
}

function VersionRow({ version, playing, restoring, locked, onPlay, onRestore }: {
  version: TrackVersion; playing: boolean; restoring: boolean; locked: boolean; onPlay: () => void; onRestore: () => void;
}) {
  const theme = useAppearance();
  const Glyph = playing ? PauseGlyph : PlayGlyph;
  const small = { color: theme.muted, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale, lineHeight: 18 * theme.scale, fontVariant: ['tabular-nums' as const] };
  const play = <Pressable accessibilityRole="button" accessibilityLabel={`${playing ? 'Pause' : 'Play'} version ${version.number}`} disabled={restoring} onPress={onPlay}
    style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.accent + (pressed ? '47' : '29') })}>
    <Glyph size={20} color={theme.accent} />
  </Pressable>;
  const words = <View style={theme.large ? undefined : { flex: 1, minWidth: 0 }}>
    <Text style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 16 * theme.scale, fontWeight: '700' }}>version {version.number}</Text>
    {!!version.since && <Text style={small}>{when(version.since)}</Text>}
    <Text style={small}>{facts(version)}</Text>
  </View>;
  const end = version.current ? <Text style={{ color: theme.accent, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale, fontWeight: '700', paddingHorizontal: 8 }}>now</Text>
    : <Action label={restoring ? 'restoring…' : 'restore'} accessibilityLabel={`Restore version ${version.number}`} disabled={locked} onPress={onRestore} />;
  const row = { flexDirection: 'row', alignItems: 'center', gap: 12 } as const;
  const card = { padding: 10, marginHorizontal: -10, borderRadius: 14, backgroundColor: version.current ? theme.raised : 'transparent' };
  // at the large text sizes the words take the width and the buttons go under them
  return theme.large ? <View style={[card, { gap: 10 }]}>{words}<View style={[row, { flexWrap: 'wrap' }]}>{play}{end}</View></View>
    : <View style={[card, row]}>{play}{words}{end}</View>;
}
