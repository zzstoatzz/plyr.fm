import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Image, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { createCatalogPages } from '@plyr/next-core/catalog/pages';
import { mentionRows, type MentionRow } from '@plyr/next-core/track-mention-list';
import { mentionParts, mentionTotal, type MentionPart } from '@plyr/next-core/track-mentions';
import { ActionRow } from './ActionRow';
import { api } from './api-client';
import { useAppearance } from './appearance';
import { Cover, useResource } from './CatalogPieces';
import { ArrowsClockwise, ArrowSquareOut, At, CaretRight } from './icons';
import { LoadMore } from './LoadMore';
import { Sheet } from './Sheet';
import { Text as Words } from './Text';
import { toast } from './toast';
import { trackMentions } from './track-extras';
import { WaveLoading } from './WaveLoading';
import { useRouter } from 'expo-router';

const openUrl = (url: string) => void Linking.openURL(url).catch(() => toast.error('couldn’t open that link'));

/** "40 in the atmosphere": other apps' records that point at the track, a row per app. One record opens its own page, more open a list. */
export function TrackMentions({ id }: { id: string }) {
  const theme = useAppearance();
  const load = useCallback(() => trackMentions.load(id), [id]);
  const mentions = useResource(load).data;
  const parts = useMemo(() => mentionParts(mentions ?? []), [mentions]);
  const [open, setOpen] = useState(false);
  const [listed, setListed] = useState<MentionPart>();
  const [appsHeight, setAppsHeight] = useState(0);
  // a kilobyte or two each, here before the press so the list opens with them drawn
  useEffect(() => { for (const { icon } of parts) void Image.prefetch(icon).catch(() => {}); }, [parts]);
  if (!mentions || !parts.length) return null;
  const close = () => setOpen(false);
  const show = () => {
    // one app: straight to who; more: which app first
    setListed(parts.length === 1 && !parts[0].href ? parts[0] : undefined);
    setOpen(true);
  };
  return <>
    <Pressable testID="in-the-atmosphere" accessibilityRole="button" onPress={show}
      style={({ pressed }) => [styles.button, { borderColor: theme.hairline, backgroundColor: pressed ? theme.hover : 'transparent' }]}>
      <At size={19} color={theme.muted} />
      <Text style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale, fontVariant: ['tabular-nums'] }}>
        <Text style={{ color: theme.text, fontWeight: '700' }}>{mentionTotal(mentions)}</Text> in the atmosphere
      </Text>
    </Pressable>
    {open && <Sheet title={listed ? `${listed.label} on ${listed.domain}` : 'in the atmosphere'} close={close}>
      {listed ? <MentionList id={id} part={listed} close={close} minHeight={appsHeight} /> : <View testID="mention-apps" onLayout={event => setAppsHeight(event.nativeEvent.layout.height)}>
        <Words style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale, marginBottom: 6 }}>where this track turns up in other apps</Words>
        {parts.map(part => <AppRow key={part.domain + part.noun} part={part} onPress={() => part.href ? openUrl(part.href) : setListed(part)} />)}
      </View>}
    </Sheet>}
  </>;
}

function AppRow({ part, onPress }: { part: MentionPart; onPress: () => void }) {
  const theme = useAppearance();
  const [missing, setMissing] = useState(false);
  const Go = part.href ? ArrowSquareOut : CaretRight;
  return <Pressable accessibilityRole={part.href ? 'link' : 'button'} accessibilityLabel={`${part.label} on ${part.domain}`} onPress={onPress}
    style={({ pressed }) => [styles.row, { opacity: pressed ? 0.6 : 1 }]}>
    {/* the app's first letter shows until its icon does, and stays when it has none */}
    <View style={[styles.icon, { backgroundColor: theme.raised }]}>
      <Text style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 16, fontWeight: '700' }}>{part.domain[0]}</Text>
      {!missing && <Image accessibilityIgnoresInvertColors source={{ uri: part.icon }} fadeDuration={0} onError={() => setMissing(true)} style={StyleSheet.absoluteFill} />}
    </View>
    <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
      <Words style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 16 * theme.scale, fontWeight: '600' }}>{part.domain}</Words>
      <Words style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale, fontVariant: ['tabular-nums'] }}>{part.label}</Words>
    </View>
    <Go size={16} color={theme.faint} />
  </Pressable>;
}

const styles = StyleSheet.create({
  button: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, marginTop: 8, paddingLeft: 14, paddingRight: 17, borderWidth: 1, borderRadius: 999 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingVertical: 6 },
  icon: { width: 38, height: 38, borderRadius: 10, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }
});

/** `minHeight`: the app list it took over from, so the sheet doesn't drop and grow again while this loads. */
function MentionList({ id, part, close, minHeight }: { id: string; part: MentionPart; close: () => void; minHeight: number }) {
  const theme = useAppearance();
  const router = useRouter();
  const [pager] = useState(() => createCatalogPages<MentionRow>(cursor => mentionRows(part, (...read) => api.trackMentionRecords(id, ...read), cursor), () => 0));
  const view = useSyncExternalStore(pager.subscribe, pager.snapshot);
  useEffect(() => {
    pager.connect();
    void pager.refresh();
    return pager.disconnect;
  }, [pager]);
  const open = (row: MentionRow) => {
    if (row.href) return openUrl(row.href);
    close();
    router.push({ pathname: '/u/[handle]', params: { handle: row.handle ?? row.did } });
  };
  return <View testID="mention-list" style={{ gap: 4, minHeight }}>
    {view.data.map(row => <Pressable key={row.key} accessibilityRole="link" onPress={() => open(row)}
      style={({ pressed }) => ({ flexDirection: 'row', gap: 12, paddingVertical: 8, minHeight: 56, opacity: pressed ? 0.6 : 1 })}>
      <Cover uri={row.avatar} round size={40} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 12 }}>
          <Words numberOfLines={1} style={{ flex: 1, color: theme.text, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, fontWeight: '600' }}>{row.name}</Words>
          {!!row.date && <Words style={{ color: theme.faint, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale }}>{row.date}</Words>}
        </View>
        {!!row.detail && <Words numberOfLines={2} style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale, lineHeight: 19 * theme.scale }}>{row.detail}</Words>}
      </View>
    </Pressable>)}
    {view.loading && <WaveLoading label="Loading mentions" />}
    {view.error && !view.loading && <><Words style={{ color: theme.muted }}>couldn’t load these</Words><ActionRow label="retry" icon={ArrowsClockwise} onPress={() => void pager.retry()} /></>}
    {!view.loading && !view.error && !view.cursor && !view.data.length && <Words style={{ color: theme.muted }}>nothing here anymore.</Words>}
    <LoadMore more={view.cursor} loading={view.loading} error={view.error} load={() => pager.more()} />
  </View>;
}
