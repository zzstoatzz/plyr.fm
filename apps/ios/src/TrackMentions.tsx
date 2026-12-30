import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { Image, Linking, PixelRatio, Pressable, StyleSheet, Text, View } from 'react-native';
import { compactCount, mentionPages, mentionRows, type MentionRow, type TrackMentions as Mentions } from '@plyr/next-core/track-mentions';
import { api } from './api-client';
import { useAppearance } from './appearance';
import { Cover, useResource } from './CatalogPieces';
import { coverSources } from './cover-sources';
import { At, CaretDown, CaretRight } from './icons';
import { LoadMore } from './LoadMore';
import { Sheet } from './Sheet';
import { Text as Words } from './Text';
import { toast } from './toast';
import { trackMentions } from './track-extras';
import { WaveLoading } from './WaveLoading';
import { LoadFailed } from './LoadFailed';
import { useRouter } from 'expo-router';

const FACE = 40;
const openUrl = (url: string) => void Linking.openURL(url).catch(() => toast.error('couldn’t open that link'));

/** "17 in the atmosphere": who mentioned the track in other apps, a row per person and app. */
export function TrackMentions({ id }: { id: string }) {
  const theme = useAppearance();
  const load = useCallback(() => trackMentions.load(id), [id]);
  // the last answer at once, while a newer one loads
  const mentions = useResource(load).data ?? trackMentions.peek(id);
  const [open, setOpen] = useState(false);
  // small, and here before the press, so the list opens with the faces it starts with drawn
  useEffect(() => {
    for (const { icon, avatar } of mentions?.data.slice(0, 8) ?? []) {
      const face = coverSources(avatar, FACE, PixelRatio.get())[0];
      for (const uri of face ? [icon, face] : [icon]) void Image.prefetch(uri).catch(() => {});
    }
  }, [mentions]);
  if (!mentions?.data.length) return null;
  const close = () => setOpen(false);
  return <>
    <Pressable testID="in-the-atmosphere" accessibilityRole="button" onPress={() => setOpen(true)}
      style={({ pressed }) => [styles.button, theme.large && styles.tallButton, { borderColor: theme.hairline, backgroundColor: pressed ? theme.hover : 'transparent' }]}>
      <At size={theme.grow(19)} color={theme.muted} />
      <Words style={{ flexShrink: 1, color: theme.muted, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale, fontVariant: ['tabular-nums'] }}>
        <Text style={{ color: theme.text, fontWeight: '700' }}>{compactCount(mentions.total)}</Text> in the atmosphere
      </Words>
    </Pressable>
    {open && <Sheet title="in the atmosphere" close={close}>
      <Words style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale, marginBottom: 6 }}>where this track turns up in other apps</Words>
      <MentionList id={id} first={mentions} close={close} />
    </Sheet>}
  </>;
}

/** `first`: the rows the button counted. */
function MentionList({ id, first, close }: { id: string; first: Mentions; close: () => void }) {
  const router = useRouter();
  const [pager] = useState(() => mentionPages(first, async cursor => mentionRows(await api.trackMentions(id, cursor))));
  const view = useSyncExternalStore(pager.subscribe, pager.snapshot);
  const [opened, setOpened] = useState('');
  useEffect(() => {
    pager.connect();
    return pager.disconnect;
  }, [pager]);
  const press = (row: MentionRow) => {
    if (row.links.length > 1) return setOpened(opened === row.key ? '' : row.key);
    if (row.links.length) return openUrl(row.links[0].href);
    close();
    router.push({ pathname: '/u/[handle]', params: { handle: row.handle ?? row.did } });
  };
  return <View testID="mention-list" style={{ gap: 4 }}>
    {view.data.map(row => <Mention key={row.key} row={row} open={opened === row.key} onPress={() => press(row)} />)}
    {view.loading && <WaveLoading label="Loading mentions" />}
    {view.error && !view.loading && <LoadFailed what="these" retry={() => void pager.retry()} />}
    <LoadMore more={view.cursor} loading={view.loading} error={view.error} load={() => pager.more()} />
  </View>;
}

function Mention({ row, open, onPress }: { row: MentionRow; open: boolean; onPress: () => void }) {
  const theme = useAppearance();
  const many = row.links.length > 1;
  const Turn = open ? CaretDown : CaretRight;
  const small = { color: theme.muted, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale, lineHeight: 19 * theme.scale };
  const text = open ? undefined : row.links[0]?.text;
  const when = { color: theme.faint, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale };
  return <>
    <Pressable accessibilityRole={many ? 'button' : 'link'} accessibilityLabel={[row.name, row.domain, row.summary, row.date, text].filter(Boolean).join(', ')} accessibilityState={many ? { expanded: open } : undefined} onPress={onPress}
      style={({ pressed }) => [styles.row, { opacity: pressed ? 0.6 : 1 }]}>
      <View style={styles.face}>
        <Cover uri={row.avatar} round size={FACE} instant />
        <AppIcon row={row} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={theme.large ? undefined : { flexDirection: 'row', alignItems: 'baseline', gap: 12 }}>
          <Words numberOfLines={1} style={{ flex: theme.large ? undefined : 1, color: theme.text, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, fontWeight: '600' }}>{row.name}</Words>
          {!!row.date && <Words style={when}>{row.date}</Words>}
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Words style={[small, { flex: 1, fontVariant: ['tabular-nums'] }]}>{row.domain} · {row.summary}</Words>
          {many && <Turn size={14} color={theme.faint} />}
        </View>
        {!!text && <Words numberOfLines={2} style={[small, { color: theme.text }]}>{text}</Words>}
      </View>
    </Pressable>
    {many && open && row.links.map(link => <Pressable key={link.uri} accessibilityRole="link" onPress={() => openUrl(link.href)}
      style={({ pressed }) => [styles.link, { opacity: pressed ? 0.6 : 1 }]}>
      <Words numberOfLines={2} style={[small, { flex: 1, color: theme.text }]}>{link.text || row.domain}</Words>
      {!!link.date && <Words style={when}>{link.date}</Words>}
    </Pressable>)}
  </>;
}

/** In the corner of a face. The app's first letter shows until its icon does, and stays when it has none. */
function AppIcon({ row }: { row: MentionRow }) {
  const theme = useAppearance();
  const [missing, setMissing] = useState(false);
  return <View style={[styles.badge, { borderColor: theme.surface, backgroundColor: theme.raised }]}>
    <Text style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 10, fontWeight: '700' }}>{row.domain[0]}</Text>
    {!missing && <Image accessibilityIgnoresInvertColors source={{ uri: row.icon }} fadeDuration={0} onError={() => setMissing(true)} style={StyleSheet.absoluteFill} />}
  </View>;
}

const styles = StyleSheet.create({
  button: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, marginTop: 8, paddingLeft: 14, paddingRight: 17, borderWidth: 1, borderRadius: 999 },
  tallButton: { borderRadius: 24, paddingVertical: 8 },
  row: { flexDirection: 'row', gap: 12, paddingVertical: 8, minHeight: 56 },
  // as tall as the face, not the row, so the icon stays in its corner
  face: { alignSelf: 'flex-start' },
  link: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44, paddingVertical: 6, paddingLeft: 52 },
  badge: { position: 'absolute', right: -6, bottom: -5, width: 22, height: 22, borderWidth: 2, borderRadius: 7, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }
});
