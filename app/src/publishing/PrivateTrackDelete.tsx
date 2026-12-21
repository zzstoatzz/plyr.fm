import { sayFailure } from '@plyr/next-core/plain-error';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import type { Track } from '@plyr/next-core/api';
import { getAuth, type Auth } from '../auth-state';
import { Action, Copy, row } from '../controls';
import { Trash } from '../icons';
import { PlayerControl } from '../PlayerControl';
import type { privatePds } from './private-pds';

export function PrivateTrackDelete({ track, auth, deletion, deleted, open = false, cancel, compact = false }: {
  track: Track; auth: Auth; deletion: ReturnType<typeof privatePds>['deletion']; deleted: () => void;
  /** start at the confirmation, for a sheet that was opened to delete */
  open?: boolean;
  /** where cancelling goes when the confirmation started open */
  cancel?: () => void;
  /** an icon among the track page's other icon controls; the confirmation takes its own line below them */
  compact?: boolean;
}) {
  const [state, setState] = useState<'closed' | 'confirm' | 'unknown' | 'present'>(open ? 'confirm' : 'closed');
  const [busy, setBusy] = useState(false), [message, setMessage] = useState<string>();
  const live = useRef(true), locked = useRef(false);
  const sameSession = () => getAuth().did === auth.did && getAuth().rpc === auth.rpc;
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  async function run(remove: boolean) {
    if (locked.current || !sameSession()) return;
    locked.current = true; setBusy(true); setMessage(undefined);
    try {
      const result = await (remove ? deletion.remove(track) : deletion.check(track));
      if (!sameSession()) return;
      if (result === 'deleted') { if (live.current) deleted(); return; }
      if (live.current) { setState('present'); setMessage('this track is still here. review it before deleting again.'); }
    } catch (error) {
      if (live.current && sameSession()) { setState('unknown'); setMessage(sayFailure(error, 'could not confirm deletion. check again.')); }
    } finally { locked.current = false; if (live.current && sameSession()) setBusy(false); }
  }
  if (state === 'closed' && compact) return <PlayerControl icon={Trash} label={`Delete ${track.metadata.title}`} destructive onPress={() => setState('confirm')} />;
  if (state === 'closed') return <View style={{ alignSelf: 'flex-start', gap: 6 }}>
    <Action label={`Delete ${track.metadata.title}`} destructive onPress={() => setState('confirm')} />
  </View>;
  return <View style={{ gap: 10, ...(compact && { flexBasis: '100%', alignItems: 'center' }) }}>
    <Copy center={compact}>delete “{track.metadata.title}”? this deletes the current version, including changes made elsewhere. it cannot be undone here.</Copy>
    {message && <Copy live center={compact}>{message}</Copy>}
    <View style={[row, compact && { justifyContent: 'center' }]}>
      {!auth.privateDeleting ? <Action label="Sign in again to delete" href={{ pathname: '/login', params: { return_to: '/track/' + track.id } }} />
        : state === 'unknown' ? <Action label={busy ? 'Checking deletion…' : 'Check deletion'} disabled={busy} onPress={() => void run(false)} />
          : <Action label={busy ? 'Deleting…' : 'Delete current track'} primary destructive disabled={busy} onPress={() => void run(true)} />}
      <Action label="Cancel deletion" disabled={busy} onPress={() => { if (cancel) { cancel(); return; } setState('closed'); setMessage(undefined); }} />
    </View>
  </View>;
}
