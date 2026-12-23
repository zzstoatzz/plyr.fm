import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { Linking, Pressable, Text, View } from 'react-native';
import { createCatalogPages } from '@plyr/next-core/catalog/pages';
import { mentionRows, type MentionRow } from '@plyr/next-core/track-mention-list';
import { mentionParts, type MentionPart } from '@plyr/next-core/track-mentions';
import { ActionRow } from './ActionRow';
import { api } from './api-client';
import { useAppearance } from './appearance';
import { Cover, useResource } from './CatalogPieces';
import { ArrowsClockwise } from './icons';
import { LoadMore } from './LoadMore';
import { Sheet } from './Sheet';
import { Text as Words } from './Text';
import { toast } from './toast';
import { WaveLoading } from './WaveLoading';
import { useRouter } from 'expo-router';

const openUrl = (url: string) => void Linking.openURL(url).catch(() => toast.error('couldn’t open that link'));

/** "129 plays on teal.fm · 2 posts on bsky.app": other apps' records that point at the track. One opens its own page, more open a list. */
export function TrackMentions({ id }: { id: string }) {
  const theme = useAppearance();
  const load = useCallback(() => api.trackMentions(id), [id]);
  const parts = mentionParts(useResource(load).data ?? []);
  const [listed, setListed] = useState<MentionPart>();
  if (!parts.length) return null;
  const size = { fontFamily: theme.fontFamily, fontSize: 13 * theme.scale, lineHeight: 20 * theme.scale };
  return <>
    <Text style={{ ...size, color: theme.faint, textAlign: 'center', fontVariant: ['tabular-nums'] }}>
      {parts.map((part, index) => <Text key={part.domain + part.label}>
        {index ? '  ·  ' : ''}<Text accessibilityRole={part.href ? 'link' : 'button'} onPress={() => part.href ? openUrl(part.href) : setListed(part)}>{part.label} on <Text style={{ color: theme.muted }}>{part.domain}</Text></Text>
      </Text>)}
    </Text>
    {listed && <Sheet title={`${listed.label} on ${listed.domain}`} close={() => setListed(undefined)}><MentionList id={id} part={listed} close={() => setListed(undefined)} /></Sheet>}
  </>;
}

function MentionList({ id, part, close }: { id: string; part: MentionPart; close: () => void }) {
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
  return <View testID="mention-list" style={{ gap: 4 }}>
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
