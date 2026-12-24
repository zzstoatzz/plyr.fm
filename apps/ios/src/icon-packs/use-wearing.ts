import { isLocalPack, type LocalPack } from '@plyr/next-core/icon-pack-wearing';
import { useAppPreferences } from '../preference-context';
import { takeOff, wearLocal } from './wear';
import { useWornPack } from './worn';

/** `on` is what's worn now: a pack's uri, the id of one that's only on this phone, or '' for plyr.fm's own */
export function useWearing() {
  const { preferences, setPreferences } = useAppPreferences();
  const worn = useWornPack()?.uri ?? '';
  return {
    on: preferences.iconPack || (isLocalPack(worn) ? worn : ''),
    wearPack: (uri: string) => setPreferences({ iconPack: uri }),
    /** other devices go back to plyr.fm's icons: they don't have this pack */
    async wearDraft(pack: LocalPack) {
      await wearLocal(pack, preferences);
      // after, so the setting changing doesn't take the pack back off
      if (preferences.iconPack) setPreferences({ iconPack: '' });
    },
    wearOurs() {
      takeOff();
      setPreferences({ iconPack: '' });
    }
  };
}
