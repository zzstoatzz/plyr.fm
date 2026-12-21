import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { useAuth } from '../auth';
import { type Auth } from '../auth-state';
import { Status, useResource, type Play } from '../CatalogPieces';
import { CollectionHero } from '../CollectionHero';
import { Copy } from '../controls';
import { usePlayback } from '../playback-context';
import { TrackRows } from '../TrackRows';
import { CollectionEditor } from './CollectionEditor';
import { onlyYouDetail } from './only-you';

// the play label goes to plyr.fm's queue service, so an only-you playlist's name never does
const PLAY_LABEL = 'playlist';

/** an only-you playlist, read by its owner's own app from their own space; anyone else gets not-found */
export function OnlyYouPlaylist({ owner, rkey, onPlay }: { owner: string; rkey: string; onPlay: Play }) {
  const auth = useAuth();
  if (!auth.ready) return <Status loading />;
  if (auth.did !== owner || !auth.rpc) return <Copy>we couldn’t find that playlist.</Copy>;
  return <Owned key={String(auth.did)} auth={auth} rkey={rkey} onPlay={onPlay} />;
}

function Owned({ auth, rkey, onPlay }: { auth: Auth; rkey: string; onPlay: Play }) {
  // null is gone; keyed by account and session, not every auth update
  const { did, rpc } = auth;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const load = useCallback(() => onlyYouDetail(auth, rkey).then(found => found ?? null), [did, rpc, rkey]);
  const result = useResource(load, 0, true);
  const player = usePlayback();
  const [editing, setEditing] = useState(false);
  const focus = useRef({ visited: false, retry: result.retry });
  focus.current.retry = result.retry;
  useFocusEffect(useCallback(() => {
    if (focus.current.visited) focus.current.retry();
    focus.current.visited = true;
  }, []));
  if (result.data === undefined && !result.error) return <Status loading />;
  const list = result.data;
  if (!list) return result.error ? <Status error={result.error} retry={result.retry} /> : <Copy>this playlist is gone.</Copy>;
  const tracks = list.members.flatMap(member => member.track ? [member.track] : []);
  const title = list.metadata.name ?? 'playlist';
  const missing = list.metrics.member_count - tracks.length;
  return <>
    <CollectionHero list={list} tracks={tracks} title={title} onlyYou
      onPlay={(track, queue) => onPlay(track, queue, PLAY_LABEL)}
      onEnqueue={() => player.enqueueAll(tracks, PLAY_LABEL)} onEdit={() => setEditing(true)} />
    {missing > 0 && <Copy>{missing} no longer available.</Copy>}
    <TrackRows tracks={tracks} onPlay={(track, queue) => onPlay(track, queue, PLAY_LABEL)} />
    {!list.members.length && <Copy>no tracks yet. add some from any track’s menu.</Copy>}
    {editing && <CollectionEditor auth={auth} list={list} onlyYouList close={() => setEditing(false)} saved={() => result.retry()} />}
  </>;
}
