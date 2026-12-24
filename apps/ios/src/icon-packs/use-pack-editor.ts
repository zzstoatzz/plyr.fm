import { useEffect, useRef, useState } from 'react';
import { draftOf, newLocalId } from '@plyr/next-core/icon-pack-wearing';
import type { Doodle, FreshDoodle, PackDraft } from '@plyr/next-core/icon-packs';
import type { SwappableIcon } from '@plyr/next-core/icons';
import { sayFailure } from '@plyr/next-core/plain-error';
import { useAuth } from '../auth';
import { dropLocalPack, keepLocalPack, localPacks } from './local-packs';
import { useWearing } from './use-wearing';

type Editing = { /** set once there's something of yours to keep */ id: string; draft: PackDraft };

/**
 * Changes the pack you're wearing. Your first change to someone else's makes it a pack of your own that
 * credits theirs, and every change is worn and kept on this phone as you make it.
 */
export function usePackEditor() {
  const { ready, did } = useAuth();
  const { on, wearDraft } = useWearing();
  /** null once the pack turns out to be gone */
  const [editing, setEditing] = useState<Editing | null>();
  const [failed, setFailed] = useState('');
  const [stuck, setStuck] = useState(false);
  // what the next change builds on, even before this one is drawn
  const latest = useRef<Editing>(undefined);

  useEffect(() => {
    if (!ready || latest.current) return;
    let live = true;
    void draftOf(on, did, localPacks).then(found => {
      if (!live) return;
      if (found) latest.current = found;
      setEditing(found);
    }, failure => { if (live) setFailed(sayFailure(failure, "couldn't load that icon pack. try again in a moment.")); });
    return () => { live = false; };
    // the pack worn when the screen opened: changing it changes what's worn
  }, [ready]);

  async function change(next: Partial<PackDraft>) {
    if (!latest.current) return;
    const { id, draft } = latest.current;
    const now = latest.current = { id: id || newLocalId(), draft: { ...draft, ...next } };
    setEditing(now);
    const pack = { ...now.draft, id: now.id };
    // a phone that won't store it still wears it until the app closes
    try { keepLocalPack(pack); setStuck(false); } catch { setStuck(true); }
    // a new name changes nothing you can see
    if (next.icons || !id) await wearDraft(pack);
  }

  return {
    editing, failed, stuck, change,
    set(slot: SwappableIcon, icon?: Doodle | FreshDoodle) {
      const { [slot]: _before, ...rest } = latest.current?.draft.icons ?? {};
      return change({ icons: icon ? { ...rest, [slot]: icon } : rest });
    },
    drop() { if (latest.current?.id) dropLocalPack(latest.current.id); }
  };
}
