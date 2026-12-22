import { useState } from 'react';
import { Platform, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import type { Track } from '@plyr/next-core/api';
import { trackArtwork } from '@plyr/next-core/artwork';
import { shortDate } from '@plyr/next-core/dates';
import { tracksContext } from '@plyr/next-core/play-context';
import { sayFailure } from '@plyr/next-core/plain-error';
import { isPrivateTrack } from '@plyr/next-core/track-access';
import { ActionRow } from './ActionRow';
import { useAppearance } from './appearance';
import { useAuth } from './auth';
import { Cover } from './CatalogPieces';
import { Pill, PlayPill } from './HeroPieces';
import { CaretRight, PencilSimple as Pencil, Queue, Trash } from './icons';
import { usePlayback } from './playback';
import { createPds } from './pds';
import { confirmTrackDelete } from './publishing/confirm-delete';
import { ShareLink } from './ShareLink';
import { Sheet } from './Sheet';
import { Text } from './Text';
import { toast } from './toast';

/** Everything about one of your tracks from the you tab's wall: play, queue, edit, open, share, delete. */
export function PortalTrackSheet({ track, who, queue, close, deleted, deletePrivate }: {
  track: Track; who: string; queue: Track[]; close: () => void; deleted: () => void;
  /** only-you tracks delete through their own space; absent when this session can't */
  deletePrivate?: () => void;
}) {
  const theme = useAppearance();
  const auth = useAuth();
  const player = usePlayback();
  const router = useRouter();
  const [destination, setDestination] = useState<Href>();
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const hidden = isPrivateTrack(track);
  const facts = [who, !hidden && `${track.metrics.play_count.toLocaleString()} ${track.metrics.play_count === 1 ? 'play' : 'plays'}`, shortDate(new Date(track.metadata.created_at))].filter(Boolean).join(' · ');
  // iOS can't push a screen while the sheet's modal is still up: go once it has closed
  const go = (href: Href) => { if (Platform.OS === 'ios') setDestination(href); else { close(); router.push(href); } };
  const finish = () => {
    if (destination) { close(); router.push(destination); }
    else if (deleting) deletePrivate?.();
  };
  // the private delete is its own sheet, which can only open once this one has gone
  const handOff = () => { if (Platform.OS === 'ios') setDeleting(true); else deletePrivate?.(); };
  const remove = () => confirmTrackDelete(track.metadata.title, () => {
    setBusy(true);
    createPds(auth).deleteTrack(track.record.uri).then(() => {
      toast.success(`deleted "${track.metadata.title}"`);
      deleted();
      close();
    }, failure => {
      setBusy(false);
      toast.error(sayFailure(failure, 'could not delete this track. try again.'));
    });
  });
  return <Sheet title={track.metadata.title} close={close} visible={!destination && !deleting} onDismiss={finish}>
    <Text numberOfLines={1} style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale, marginTop: -6, marginBottom: 12 }}>{facts}</Text>
    <View style={{ flexDirection: 'row', gap: 14, alignItems: 'center', marginBottom: 8 }}>
      <Cover uri={trackArtwork(track)} size={84} />
      <View style={{ flex: 1, gap: 8 }}>
        <PlayPill context={tracksContext([track])} name={track.metadata.title} iconSize={18}
          start={() => { player.play(track, queue.some(item => item.record.uri === track.record.uri) ? queue : [track], 'your uploads'); close(); }} />
        {!hidden && <Pill icon={<Queue size={18} color={theme.text} />} label="add to queue" accessibilityLabel={`add ${track.metadata.title} to queue`}
          onPress={() => { player.enqueue(track); close(); }} />}
      </View>
    </View>
    <ActionRow icon={Pencil} label="edit details" onPress={() => go({ pathname: '/edit-track/[id]', params: { id: track.id } })} />
    <ActionRow icon={CaretRight} label="open the track" onPress={() => go({ pathname: '/track/[id]', params: { id: track.id } })} />
    {!hidden && <ShareLink menu path={`/track/${encodeURIComponent(track.id)}`} />}
    {hidden ? deletePrivate && <ActionRow icon={Trash} label="delete" onPress={handOff} />
      : <ActionRow icon={Trash} label="delete" disabled={busy} onPress={remove} />}
  </Sheet>;
}
