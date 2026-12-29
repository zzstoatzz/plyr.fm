import { sayFailure } from '@plyr/next-core/plain-error';
import { useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { login, useAuth } from '../../../../src/auth';
import type { Did } from '../../../../src/auth-state';
import { Action, Copy, Page } from '../../../../src/controls';
import { JamPanel } from '../../../../src/jam/JamPanel';
import { enterJam } from '../../../../src/jam/session';
import { usePlayback } from '../../../../src/playback';

export default function JamRoom() {
  const { room } = useLocalSearchParams<{ room: string }>();
  const auth = useAuth();
  const player = usePlayback();
  const [host, key] = (room ?? '').split('~');
  const joined = player.jam?.host === host && player.jam.key === key;
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const link = `/jam/${encodeURIComponent(room ?? '')}`;

  async function run(action: () => unknown, failed: string) {
    if (busy) return;
    setBusy(true); setError('');
    try { await action(); }
    catch (failure) { setError(sayFailure(failure, failed)); }
    finally { setBusy(false); }
  }

  const playing = joined && player.jam?.state?.playing;
  return <Page title="jam room">
    {!auth.ready ? <Copy>checking sign-in…</Copy>
      : !auth.did ? <Action primary label="Sign in to join" href={`/login?return_to=${encodeURIComponent(link)}`} />
      : !auth.jamSpace ? <>
        <Copy>allow plyr.fm to create and join jams with this account.</Copy>
        <Action primary label="allow jams" disabled={busy} onPress={() => void run(() => login(auth.did!, false, link), 'couldn’t open sign-in. try again.')} />
      </>
      : !joined ? <Action primary label="Join Jam" disabled={busy} onPress={() => void run(() => enterJam(player, { host: host as Did, key }), 'couldn’t join the jam. try again.')} />
      : <>
        {playing && !player.status.playing && !player.loading && <Action primary label="Play audio on this device" onPress={() => player.jamCommand({ action: 'play' })} />}
        <JamPanel adding={adding} setAdding={setAdding} returnTo={link} navigate={router.push} />
      </>}
    {!!error && <Copy live>{error}</Copy>}
  </Page>;
}
