import { useEffect, useState } from 'react';
import { View } from 'react-native';
import type { Painted, Picture } from '@plyr/next-core/icon-pack-wearing';
import type { SwappableIcon } from '@plyr/next-core/icons';
import { useAppearance } from '../appearance';
import { useAppPreferences } from '../preference-context';
import { Doodle } from './Doodle';
import { OUR_ICONS } from './our-icons';
import { paint } from './paint';
import { OurIcons } from './worn';

/** a doodl drawing the way you'd wear it: in your accent color, or as drawn */
export function Drawing({ picture, slot, size }: { picture: Picture; slot?: SwappableIcon; size: number }) {
  const theme = useAppearance();
  const { iconColors, accent } = useAppPreferences().preferences;
  const [icon, setIcon] = useState<Painted | null>();
  useEffect(() => {
    let live = true;
    void paint(picture, slot, { iconColors, accent }).then(painted => { if (live) setIcon(painted); }, () => { if (live) setIcon(null); });
    return () => { live = false; };
  }, [picture, slot, iconColors, accent]);
  if (icon) return <Doodle icon={icon} size={size} color={theme.text} />;
  // plyr.fm's own when the drawing can't be shown, which is what the app wears then
  const Ours = icon === null && slot ? OUR_ICONS[slot] : undefined;
  return Ours ? <OurIcons value><Ours size={size * 0.65} color={theme.muted} fill={slot === 'liked' ? theme.muted : 'none'} /></OurIcons> : <View style={{ width: size, height: size }} />;
}
