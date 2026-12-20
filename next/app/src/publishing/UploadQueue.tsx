import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { Image, Pressable, View } from 'react-native';
import { useAuth } from '../auth';
import { trackIdFromUri } from '@plyr/next-core/api';
import { guardLeave } from './leave-guard';
import { uploadPillItems, uploadSections } from '@plyr/next-core/publishing/upload-pill';
import type { PillItem } from '@plyr/next-core/job-pill';
import { router } from 'expo-router';
import Svg, { Circle } from 'react-native-svg';
import { Cover } from '../CatalogPieces';
import { ArrowClockwise } from '../icons';
import type { PillCover } from '../job-pill';
import { useAppearance } from '../appearance';
import { Text } from '../Text';
import { uploadQueue, useUploadQueue } from './upload-queue';
import { endOrphanedUploadActivities } from './upload-activity';
import { albumUploadCover, finishAlbumUpload, retryUpload, savedAlbumUpload, subscribeAlbumUploads } from './album-uploads';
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

type Item = PillItem<PillCover>;

// no picture yet: a tint from the name, the same one the pill uses
function tint(name: string) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return `hsl(${Math.abs(hash) % 360}, 50%, 50%)`;
}

function Art({ cover, name, size }: { cover?: PillCover; name: string; size: number }) {
  const uri = typeof cover === 'string' ? cover : cover?.uri;
  if (uri && /^https?:\/\//i.test(uri)) return <Cover uri={uri} size={size} radius={size * 0.2} />;
  const style = { width: size, height: size, borderRadius: size * 0.2, backgroundColor: tint(name) };
  return uri ? <Image source={{ uri }} style={style} /> : <View style={style} />;
}

/** Where a job stands, as a mark: ✓ up, a ring filling while it moves (dim while it waits), amber ! for a problem. */
function Mark({ item }: { item: Item }) {
  const theme = useAppearance();
  if (item.state === 'done') return <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center' }}>
    <Text style={{ color: theme.onAccent, fontSize: 12, fontWeight: '700' }}>✓</Text>
  </View>;
  if (item.state === 'problem') return <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: AMBER, alignItems: 'center', justifyContent: 'center' }}>
    <Text style={{ color: '#1a1205', fontSize: 13, fontWeight: '700' }}>!</Text>
  </View>;
  const r = 9, around = 2 * Math.PI * r, filled = item.state === 'waiting' ? 0 : Math.max(0.04, item.progress ?? 0);
  return <Svg width={22} height={22} viewBox="0 0 22 22" style={{ opacity: item.state === 'moving' ? 1 : 0.45 }}>
    <Circle cx={11} cy={11} r={r} fill="none" stroke={theme.dark ? '#ffffff2e' : '#00000024'} strokeWidth={2.5} />
    <Circle cx={11} cy={11} r={r} fill="none" stroke={theme.accent} strokeWidth={2.5} strokeLinecap="round"
      strokeDasharray={`${around * filled} ${around}`} rotation={-90} origin="11, 11" />
  </Svg>;
}

/** The one button a problem row gets: try again when going again can work, fix when something has to change. */
function Remedy({ item, onEdit }: { item: Item; onEdit?: (id: string) => void }) {
  const theme = useAppearance();
  const retry = uploadQueue.retryable(item.id), fix = !retry && !!onEdit && uploadQueue.editable(item.id);
  if (!retry && !fix) return <Mark item={item} />;
  return <Pressable accessibilityRole="button" accessibilityLabel={retry ? `try ${item.title} again` : `fix ${item.title}`} hitSlop={6}
    onPress={() => retry ? void retryUpload(getAuth(), item.id) : onEdit!(item.id)}
    style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 32, paddingHorizontal: 12, borderRadius: 999, backgroundColor: theme.accent, opacity: pressed ? 0.8 : 1 })}>
    {retry && <ArrowClockwise size={14} color={theme.onAccent} weight="bold" />}
    <Text style={{ color: theme.onAccent, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale, fontWeight: '700' }}>{retry ? 'try again' : 'fix'}</Text>
  </Pressable>;
}

/** One job. The row opens the track once it's up; its one button (try again, fix, stop) sits beside, not inside. */
function JobRow({ item, number, onEdit }: { item: Item; number?: number; onEdit?: (id: string) => void }) {
  const theme = useAppearance();
  const text = { fontFamily: theme.fontFamily, fontSize: 16 * theme.scale };
  const quiet = { fontFamily: theme.fontFamily, fontSize: 13 * theme.scale };
  const below = item.state === 'problem' ? item.reason : number === undefined ? item.state === 'done' ? 'up' : item.word : undefined;
  // up (or up but not in its album): the track exists, so the row opens it
  const open = item.href && (item.state === 'done' || item.state === 'problem') ? item.href : undefined;
  const stoppable = uploadQueue.stoppable(item.id);
  const stop = () => { if (stoppable) void uploadQueue.stop([item.id]).catch(() => undefined); };
  const body = <>
    {number === undefined ? <Art cover={item.cover} name={item.title} size={44} />
      : <Text style={[quiet, { color: theme.muted, minWidth: 22 * theme.scale, fontVariant: ['tabular-nums'] }]}>{String(number).padStart(2, '0')}</Text>}
    <View style={{ flex: 1 }}>
      <Text numberOfLines={1} style={[text, { color: item.state === 'waiting' ? theme.muted : theme.text }]}>{item.title}</Text>
      {!!below && <Text numberOfLines={1} style={[quiet, { color: item.state === 'problem' ? theme.dark ? AMBER : '#a35f00' : theme.muted, fontVariant: ['tabular-nums'] }]}>{below}</Text>}
    </View>
  </>;
  const gap = number === undefined ? 12 : 10;
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: number === undefined ? 58 : 50, paddingHorizontal: 4 }}>
    {open
      ? <Pressable accessibilityRole="link" accessibilityLabel={`open ${item.title}`} onPress={() => router.navigate(open as never)}
          style={({ pressed }) => ({ flex: 1, flexDirection: 'row', alignItems: 'center', gap, alignSelf: 'stretch', borderRadius: 12, backgroundColor: pressed ? theme.hover : 'transparent' })}>{body}</Pressable>
      // a moving one stops on a long press (or the stop action), never on a stray tap
      : <Pressable accessible accessibilityLabel={item.detail ?? item.title} onLongPress={stoppable ? stop : undefined}
          accessibilityActions={stoppable ? [{ name: 'stop', label: `stop ${item.title}` }] : undefined} onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'stop') stop(); }}
          style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap, alignSelf: 'stretch' }}>{body}</Pressable>}
    {item.state === 'problem' ? <Remedy item={item} onEdit={onEdit} /> : <Mark item={item} />}
  </View>;
}

function AlbumHead({ name, items, done, cover }: { name: string; items: Item[]; done: number; cover?: PillCover }) {
  const theme = useAppearance();
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 4, paddingTop: 6, paddingBottom: 10 }}>
    <Art cover={cover} name={name} size={58} />
    <View style={{ flex: 1, gap: 2 }}>
      <Text numberOfLines={1} style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 17 * theme.scale, fontWeight: '700' }}>{name}</Text>
      <Text style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale }}>{done} of {items.length} up</Text>
      <View style={{ flexDirection: 'row', gap: 3, marginTop: 4 }}>
        {items.map(item => <View key={item.id} style={{ flex: 1, height: 4, borderRadius: 2,
          backgroundColor: item.state === 'done' ? theme.accent : item.state === 'problem' ? AMBER : theme.dark ? '#ffffff22' : '#00000018' }} />)}
      </View>
    </View>
  </View>;
}

export function UploadQueueList({ onEdit }: { onEdit?: (id: string) => void }) {
  const did = useAuth().did;
  const theme = useAppearance();
  const jobs = useUploadQueue().filter(job => job.owner === did);
  useAlbumUploads();
  // the album being uploaded brings its cover; its tracks have none of their own yet
  const plan = did ? savedAlbumUpload(did) : undefined;
  const planId = plan?.id;
  const planCover = useMemo(() => plan && albumUploadCover(plan), [planId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!jobs.length) return null;
  const sections = uploadSections(uploadPillItems(jobs, true, job => job.cover, uri => `/track/${trackIdFromUri(uri)}`));
  return <View style={{ gap: 6 }}>
    {sections.map((section, index) => <View key={section.kind === 'album' ? `album:${section.name}` : section.item.id}
      style={index ? { borderTopWidth: 1, borderTopColor: theme.dark ? '#ffffff14' : '#0000000f', paddingTop: 6 } : undefined}>
      {section.kind === 'album' ? <>
        <AlbumHead name={section.name} items={section.items} done={section.done} cover={section.cover ?? albumCover(section.name, plan?.name === section.name ? planCover : undefined)} />
        {section.items.map((item, number) => <JobRow key={item.id} item={item} number={number + 1} onEdit={onEdit} />)}
      </> : <JobRow item={section.item} onEdit={onEdit} />}
    </View>)}
  </View>;
}

const AMBER = '#f2c078';
let albumRevision = 0;
subscribeAlbumUploads(() => { albumRevision++; });
// re-render when the album being uploaded starts or finishes, so its cover comes and goes with it
function useAlbumUploads() {
  return useSyncExternalStore(subscribeAlbumUploads, () => albumRevision);
}

// the album's cover stays on its group after the album is made and its upload plan is gone
const albumCovers = new Map<string, PillCover>();
function albumCover(name: string, current?: PillCover) {
  if (current) albumCovers.set(name, current);
  return albumCovers.get(name);
}
