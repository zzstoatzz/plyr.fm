import { useCallback, useState } from 'react';
import { Pressable, View } from 'react-native';
import { atClient, profileUrl } from '@plyr/next-core/at-clients';
import { SOURCE_LINKS } from '@plyr/next-core/source-links';
import { ActionRow } from './ActionRow';
import { api } from './api-client';
import { useAppearance } from './appearance';
import { InlineLink } from './controls';
import { Docs, ChartBar, GlobeHemisphereWest, Info, LinkSimple, Radio, UserCircle } from './icons';
import { useAppPreferences } from './preference-context';
import { Sheet } from './Sheet';
import { HEADER_SCALE, Text } from './Text';

/** The ✻ beside plyr.fm on home, with the same places as the web's links menu. */
export function LinksMenu() {
  const theme = useAppearance();
  const { preferences } = useAppPreferences();
  const [open, setOpen] = useState(false);
  const [totals, setTotals] = useState<Awaited<ReturnType<typeof api.stats>>>();
  const close = useCallback(() => setOpen(false), []);
  const [source, bug] = SOURCE_LINKS;
  function show() {
    setOpen(true);
    if (!totals) void api.stats().then(setTotals).catch(() => undefined);
  }
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel="Open links menu" onPress={show}
      style={{ width: 44, height: 44, marginLeft: -14, alignItems: 'center', justifyContent: 'center' }}>
      <Text maxFontSizeMultiplier={HEADER_SCALE} style={{ color: theme.accent, fontSize: 24 * theme.scale }}>✻</Text>
    </Pressable>
    {open && <Sheet title="links" close={close}>
      <ActionRow icon={Radio} label="radio" href="/radio" onPress={close} />
      <ActionRow icon={ChartBar} label="stats" href="/stats" onPress={close} />
      <ActionRow icon={GlobeHemisphereWest} label="atlas" href="/atlas" onPress={close} />
      <ActionRow icon={UserCircle} label={`@plyr.fm on ${atClient(preferences.atprotoClient).label}`} href={profileUrl('plyr.fm', preferences.atprotoClient)} onPress={close} />
      <ActionRow icon={Info} label="status page" href="https://status.zzstoatzz.io/@plyr.fm" onPress={close} />
      <ActionRow icon={LinkSimple} label={source.title} href={source.href} onPress={close} />
      <ActionRow icon={Docs} label="documentation" href="https://docs.plyr.fm" onPress={close} />
      <ActionRow icon={Info} label={bug.title} href={bug.href} onPress={close} />
      <View style={{ paddingHorizontal: 8, paddingVertical: 14, gap: 8 }}>
        {totals && <Text style={{ color: theme.muted, fontSize: 13 * theme.scale }}>{totals.tracks.toLocaleString()} tracks · {totals.artists.toLocaleString()} artists</Text>}
        <Text style={{ color: theme.muted, fontSize: 13 * theme.scale }}><InlineLink href="https://plyr.fm/terms">terms</InlineLink> · <InlineLink href="https://plyr.fm/privacy">privacy</InlineLink></Text>
      </View>
    </Sheet>}
  </>;
}
