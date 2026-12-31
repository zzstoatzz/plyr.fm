import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { useAuth } from '../auth';
import { type Auth } from '../auth-state';
import { Status, useResource, type Play } from '../CatalogPieces';
import { CollectionHero } from '../CollectionHero';
import { Copy } from '../controls';
import { usePlaybackActions } from '../playback-context';
import { TrackRows } from '../TrackRows';
import { CollectionEditor } from './CollectionEditor';
import { onlyYouDetail } from './only-you';
import { PlaylistAdd } from './PlaylistAdd';
import { useAdding } from './playlist-making';

// the play label goes to plyr.fm's queue service, so an only-you playlist's name never does
const PLAY_LABEL = 'playlist';

/** an only-you playlist, read by its owner's own app from their own space; anyone else gets not-found */
export function OnlyYouPlaylist({ owner, rkey, edit, onPlay }: { owner: string; rkey: string; edit: boolean; onPlay: Play }) {
  const auth = useAuth();
  if (!auth.ready) return <Status loading />;
  if (auth.did !== owner || !auth.rpc) return <Copy>we couldn’t find that playlist.</Copy>;
  return <Owned key={String(auth.did)} auth={auth} rkey={rkey} edit={edit} onPlay={onPlay} />;
}

function Owned({ auth, rkey, edit, onPlay }: { auth: Auth; rkey: string; edit: boolean; onPlay: Play }) {
  // null is gone; keyed by account and session, not every auth update
  const { did, rpc } = auth;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const load = useCallback(() => onlyYouDetail(auth, rkey).then(found => found ?? null), [did, rpc, rkey]);
  const result = useResource(load, 0, true);
  const player = usePlaybackActions();
  const { list, maker, saving, edited } = useAdding(result.data ?? undefined, { mine: true, onlyYouList: true, reread: result.retry });
  const [editing, setEditing] = useState(edit);
  const focus = useRef({ visited: false, revisit: result.revisit });
  focus.current.revisit = result.revisit;
  useFocusEffect(useCallback(() => {
    if (focus.current.visited) focus.current.revisit();
    focus.current.visited = true;
  }, []));
  if (result.data === undefined && !result.error) return <Status loading />;
  const known = result.data;
  if (!known || !list) return result.error ? <Status error={result.error} retry={result.retry} /> : <Copy>this playlist is gone.</Copy>;
  const tracks = list.members.flatMap(member => member.track ? [member.track] : []);
  const title = list.metadata.name ?? 'playlist';
  const missing = known.metrics.member_count - known.members.filter(member => member.track).length;
  return <>
    <CollectionHero list={list} tracks={tracks} title={title} onlyYou
      onPlay={(track, queue) => onPlay(track, queue, PLAY_LABEL)}
      onEnqueue={() => player.enqueueAll(tracks, PLAY_LABEL)} onEdit={() => setEditing(true)} editDisabled={saving} />
    {missing > 0 && <Copy>{missing} no longer available.</Copy>}
    <TrackRows tracks={tracks} onPlay={(track, queue) => onPlay(track, queue, PLAY_LABEL)} />
    {maker && !editing && <PlaylistAdd key={list.record.uri} did={list.owner.did} tracks={tracks} name={title} onlyYou id={list.id} add={maker.add} />}
    {editing && <CollectionEditor auth={auth} list={list} onlyYouList close={() => setEditing(false)} saved={() => { edited(); result.retry(); }} />}
  </>;
}
