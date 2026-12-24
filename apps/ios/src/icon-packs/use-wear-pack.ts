import { useEffect } from 'react';
import { isLocalPack } from '@plyr/next-core/icon-pack-wearing';
import type { PersonalPreferences } from '../preference-sync';
import { wornPack } from './worn';

/** keeps what's worn on this phone the same as the setting, which follows the account, or on a pack only this phone has */
export function useWearPack({ iconPack, iconColors, accent }: Pick<PersonalPreferences, 'iconPack' | 'iconColors' | 'accent'>) {
  useEffect(() => {
    const worn = wornPack()?.uri ?? '';
    if (!iconPack && !worn) return;
    const uri = iconPack || (isLocalPack(worn) ? worn : '');
    void import('./wear').then(({ wear, takeOff }) => uri ? wear(uri, { iconColors, accent }) : takeOff());
  }, [iconPack, iconColors, accent]);
}
