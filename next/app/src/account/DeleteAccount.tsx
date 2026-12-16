import { plainMessage } from '@plyr/next-core/plain-error';
import { useState } from 'react';
import { View } from 'react-native';
import { eraseRecords, erasureOrder } from '@plyr/next-core/erase-account';
import { playlistSpace } from '../collections/only-you';
import { logout, useAuth } from '../auth';
import { NSID } from '../auth-config';
import { Action, Copy, Page } from '../controls';
import { toast } from '../toast';

/**
 * Deleting a plyr.fm account: every plyr.fm record in the listener's own account goes,
 * which takes their tracks, albums, playlists, likes, comments and settings off plyr.fm,
 * then this device signs out. The account itself belongs to its host and other apps.
 */
export function DeleteAccount() {
  const auth = useAuth();
  const [confirming, setConfirming] = useState(false);
  const [deleted, setDeleted] = useState<number>();
  const [error, setError] = useState('');
  const busy = deleted !== undefined && !error;

  async function erase() {
    if (!auth.did || !auth.rpc) return;
    setError('');
    setDeleted(0);
    try {
      if (auth.playlistSpaces) await playlistSpace(auth).deleteAll();
      await eraseRecords(auth.rpc, auth.did, erasureOrder(NSID), setDeleted);
      await logout().catch(() => {});
      toast.success('your plyr.fm account is deleted.', 6000);
    } catch (failure) {
      setError(`deleting stopped partway${plainMessage(failure) ? ` (${plainMessage(failure)!.replace(/\.$/, '')})` : ''}. try again to finish.`);
    }
  }

  if (!auth.did) return <Page title="delete account"><Copy>you’re signed out. sign in to delete your plyr.fm account.</Copy><Action label="sign in" href={{ pathname: '/login', params: { return_to: '/delete-account' } }} /></Page>;
  return <Page title="delete account" testID="delete-account-page">
    <Copy>this deletes your plyr.fm account: your tracks, albums, playlists, likes, comments and settings come off plyr.fm for good. it can’t be undone.</Copy>
    <Copy>your @{auth.handle ?? 'handle'} login stays with whoever hosts it, since other apps may use it too. to delete that as well, ask your host after this.</Copy>
    <View style={{ gap: 10 }}>
      {!confirming ? <Action destructive label="delete my plyr.fm account" onPress={() => setConfirming(true)} />
        : <>
          <Copy live>are you sure? everything you made on plyr.fm will be gone.</Copy>
          <Action destructive primary label={busy ? `deleting… ${deleted}` : error ? 'try again' : 'yes, delete everything'} disabled={busy} onPress={() => void erase()} />
          {!busy && <Action label="keep my account" onPress={() => setConfirming(false)} />}
        </>}
      {error ? <Copy live>{error}</Copy> : null}
    </View>
  </Page>;
}
