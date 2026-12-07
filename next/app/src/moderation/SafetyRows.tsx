import { useState } from 'react';
import { ActionRow } from '../ActionRow';
import { useAuth } from '../auth';
import { Flag, Prohibit } from '../icons';
import { toast } from '../toast';
import { usePlayback } from '../playback';
import { setBlocked, useBlocked } from './blocking';

/** "report …" in a menu; signed out it goes nowhere, since reports come from an account */
export function ReportRow({ label, onPress }: { label: string; onPress: () => void }) {
  const { did } = useAuth();
  return did ? <ActionRow icon={Flag} label={label} onPress={onPress} /> : null;
}

/** block or unblock an account from a menu; nothing for your own account or when signed out */
export function BlockRow({ did: target, name, done }: { did: string; name: string; done?: () => void }) {
  const { did } = useAuth();
  const blocked = useBlocked().has(target);
  const player = usePlayback();
  const [busy, setBusy] = useState(false);
  if (!did || did === target) return null;
  async function toggle() {
    setBusy(true);
    try {
      await setBlocked(target, !blocked);
      // blocking the artist you're listening to stops them too, not just future lists
      if (!blocked && player.current?.artist.did === target) {
        if (player.index + 1 < player.queue.length) void player.next(); else player.clear();
      }
      toast.info(blocked ? `unblocked ${name}` : `blocked ${name}. you won’t see their tracks or comments.`, 4000);
      done?.();
    } catch (failure) {
      toast.error(failure instanceof Error && failure.message !== 'account changed' ? failure.message : `couldn’t ${blocked ? 'unblock' : 'block'} ${name}. try again.`);
    } finally {
      setBusy(false);
    }
  }
  return <ActionRow icon={Prohibit} label={blocked ? `unblock ${name}` : `block ${name}`} disabled={busy} onPress={() => void toggle()} />;
}
