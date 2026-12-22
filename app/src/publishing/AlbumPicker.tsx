import { useEffect, useState, type ReactNode } from 'react';
import { Image, Pressable, ScrollView, View } from 'react-native';
import { albumPicks, type AlbumPick } from '@plyr/next-core/publishing/album-picks';
import { api } from '../api-client';
import { useAppearance } from '../appearance';
import { Text } from '../Text';
import { Check, Disc, Plus } from '../icons';

const TILE = 82;

/** The artist's albums an upload can join, newest first; empty until they load or when there are none. */
export function useMyAlbums(did: string | null | undefined) {
  const [albums, setAlbums] = useState<AlbumPick[]>([]);
  useEffect(() => {
    if (!did) return;
    let live = true;
    void api.albums(did, { limit: 100 }).then(page => { if (live) setAlbums(albumPicks(page.data)); }, () => undefined);
    return () => { live = false; };
  }, [did]);
  return albums;
}

/**
 * Where an upload goes: on its own (or a new album, with `noneLabel`), or onto the end of one of the artist's albums.
 * `loose` is an album name an older draft typed that matches no album; it stays shown so nothing typed is lost.
 */
export function AlbumPicker({ albums, target, onChange, noneLabel = 'none', loose, disabled, label = 'album', bleed = 0 }: {
  albums: readonly AlbumPick[]; target?: AlbumPick; onChange: (pick?: AlbumPick) => void; noneLabel?: string; loose?: string; disabled?: boolean; label?: string;
  /** how far the row may scroll out past its container's padding, to the screen edge */
  bleed?: number;
}) {
  const theme = useAppearance();
  const fresh = noneLabel === 'new album';
  const tile = (key: string, name: string, selected: boolean, onPress: (() => void) | undefined, art: ReactNode, dashed = false) =>
    <Pressable key={key} accessibilityRole="button" accessibilityLabel={name} accessibilityState={{ selected, disabled }} disabled={disabled || !onPress} onPress={onPress}
      style={({ pressed }) => ({ width: TILE, gap: 6, opacity: disabled ? 0.6 : 1, transform: [{ scale: pressed ? 0.96 : 1 }] })}>
      <View style={{ width: TILE, height: TILE, borderRadius: 12, padding: 3, borderWidth: 2, borderColor: selected ? theme.accent : 'transparent' }}>
        <View style={{ flex: 1, borderRadius: 9, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: dashed ? 'transparent' : theme.raised,
          ...(dashed ? { borderWidth: 1, borderStyle: 'dashed', borderColor: theme.border } : {}) }}>{art}</View>
        {selected && <View style={{ position: 'absolute', top: -7, right: -7, width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center',
          backgroundColor: theme.accent, borderWidth: 2, borderColor: theme.background }}><Check size={12} color={theme.onAccent} weight="bold" /></View>}
      </View>
      <Text numberOfLines={1} style={{ color: selected ? theme.text : theme.muted, fontFamily: theme.fontFamily, fontSize: 12 * theme.scale, fontWeight: selected ? '700' : '400' }}>{name}</Text>
    </Pressable>;
  return <View style={{ gap: 10 }}>
    <Text style={{ color: theme.faint, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale, fontWeight: '700' }}>{label}</Text>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={{ marginHorizontal: -bleed }} contentContainerStyle={{ gap: 12, paddingHorizontal: bleed, paddingTop: 8 }}>
      {tile('none', noneLabel, !target && !loose, () => onChange(undefined), fresh ? <Plus size={24} color={theme.text} /> : null, true)}
      {!!loose && tile('loose', loose, !target, undefined, <Disc size={26} color={theme.faint} />)}
      {albums.map(pick => tile(pick.uri, pick.name, target?.uri === pick.uri, () => onChange(pick),
        pick.cover ? <Image source={{ uri: pick.cover }} style={{ width: '100%', height: '100%' }} /> : <Disc size={26} color={theme.faint} />))}
    </ScrollView>
  </View>;
}
