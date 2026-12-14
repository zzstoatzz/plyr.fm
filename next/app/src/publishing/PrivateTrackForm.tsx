import { PlainError, sayFailure } from '@plyr/next-core/plain-error';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { trackIdFromUri } from '@plyr/next-core/api';
import { audienceOf } from '@plyr/next-core/access/audience';
import { choiceDownloads, choiceRules, moveBlocked, settleMove } from '@plyr/next-core/access/track-choice';
import { accessProblem, type AccessDraft, type UploadOptions } from '@plyr/next-core/publishing/upload-access';
import { ownerTrackAddress } from '@plyr/next-core/track-access';
import { trackArtwork } from '@plyr/next-core/artwork';
import { api } from '../api-client';
import { NSID } from '../auth-config';
import { getAuth, type Auth } from '../auth-state';
import { Cover, useResource } from '../CatalogPieces';
import { Action, Copy } from '../controls';
import { useAppearance } from '../appearance';
import { Text } from '../Text';
import { toast } from '../toast';
import { trackMoves } from '../access/track-choice';
import { AccessSection } from './AccessSection';
import { FieldError } from './UploadPieces';
import { privatePds } from './private-pds';
import type { EditorFeedback } from './TrackEditor';

/** an only-you track lives in the private space, where who can listen is all there is to change here */
export function PrivateTrackForm({ id, auth, feedback }: { id: string; auth: Auth; feedback: EditorFeedback }) {
  const theme = useAppearance();
  const rkey = ownerTrackAddress(id)!.rkey;
  const pds = useMemo(() => privatePds(auth), [auth.did, auth.rpc]);
  const load = useCallback(async () => {
    if (ownerTrackAddress(id)?.owner !== auth.did) throw new PlainError('only the artist can edit this track.');
    const found = await pds.track(rkey);
    if (!found) throw new PlainError('couldn’t find this track.');
    return found;
  }, [id, rkey, auth.did, pds]);
  const resource = useResource(load);
  const [access, setAccess] = useState<AccessDraft>({ closed: true, ways: [] });
  const [options, setOptions] = useState<UploadOptions>({ listed: true });
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const audience = audienceOf(access);
  const blocked = moveBlocked(auth, 'only-you', audience);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; feedback.busy(false); feedback.notice(); }; }, [feedback]);
  useEffect(() => { feedback.notice(error ? { message: error } : undefined); }, [error, feedback]);
  const current = () => live.current && getAuth().did === auth.did && getAuth().rpc === auth.rpc;

  async function save() {
    if (!resource.data || busy || audience === 'only-you') return;
    setChecked(true);
    const problem = blocked ?? (audience === 'supporters' ? accessProblem(access) : undefined);
    if (problem) { setError(problem); return; }
    setBusy(true); feedback.busy(true); setError(undefined);
    try {
      const rules = audience === 'supporters' ? await choiceRules(access) : [];
      const downloads = choiceDownloads(access, options);
      const cid = await trackMoves(auth).move(rkey, 'only-you', audience, rules, { ...(options.listed ? {} : { visibility: 'unlisted' }), ...(downloads ? { downloadPolicy: downloads } : {}) });
      if (!current()) return;
      const uri = `at://${auth.did}/${NSID.track}/${rkey}`;
      const status = await settleMove(api.awaitRecord, uri, cid);
      if (!current()) return;
      feedback.busy(false);
      if (status !== 'indexed') {
        // the track page would say not found until the catalog has it
        toast.success('saved. it shows up on plyr.fm in a moment.');
        router.replace('/portal');
        return;
      }
      toast.success(audience === 'everyone' ? 'anyone can play it now.' : 'saved who can listen.');
      router.replace({ pathname: '/track/[id]', params: { id: trackIdFromUri(uri) } });
    } catch (failure) {
      if (current()) setError(sayFailure(failure, 'could not change who can listen. try again.'));
    } finally { if (current()) { setBusy(false); feedback.busy(false); } }
  }
  const latest = useRef(save);
  latest.current = save;
  const label = busy ? 'Saving…' : 'Save', disabled = busy || !resource.data || audience === 'only-you';
  useEffect(() => { feedback.save({ label, disabled, onPress: () => void latest.current() }); }, [feedback, label, disabled]);
  useEffect(() => () => feedback.save(), [feedback]);

  const track = resource.data;
  if (!track) return resource.error
    ? <><Copy live>{resource.error}</Copy>{!resource.gone && <Action label="Retry loading track" onPress={resource.retry} />}</>
    : <Copy>loading track…</Copy>;
  return <>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <Cover uri={trackArtwork(track)} size={56} radius={8} />
      <Text numberOfLines={2} style={{ flex: 1, color: theme.text, fontFamily: theme.fontFamily, fontSize: 17 * theme.scale, fontWeight: '700' }}>{track.metadata.title}</Text>
    </View>
    <AccessSection access={access} onChange={next => { setAccess(next); setError(undefined); }} options={options} onOptions={setOptions}
      artist={track.metadata.artist_name || track.artist.profile.display_name || track.artist.profile.handle} title={track.metadata.title} artwork={null}
      disabled={busy} checked={checked} selling={false} />
    {blocked && <><FieldError>{blocked}</FieldError>
      <Action label="Sign in again" href={{ pathname: '/login', params: { return_to: `/edit-track/${encodeURIComponent(id)}` } }} /></>}
  </>;
}
