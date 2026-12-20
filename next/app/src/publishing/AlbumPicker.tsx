import { useEffect, useState } from 'react';
import { Image, Pressable, View } from 'react-native';
import { albumPicks, type AlbumPick } from '@plyr/next-core/publishing/album-picks';
import { api } from '../api-client';
import { useAppearance } from '../appearance';
import { Text } from '../Text';
import { Disc } from '../icons';

const SHOWN = 6;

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
export function AlbumPicker({ albums, target, onChange, noneLabel = 'none', loose, disabled }: {
  albums: readonly AlbumPick[]; target?: AlbumPick; onChange: (pick?: AlbumPick) => void; noneLabel?: string; loose?: string; disabled?: boolean;
}) {
  const theme = useAppearance();
  const [expanded, setExpanded] = useState(false);
  // the chosen album stays in view even when it sits past the first few
  const shown = expanded ? albums : albums.slice(0, SHOWN).concat(target && albums.indexOf(target) >= SHOWN ? [target] : []);
  const chip = (key: string, label: string, selected: boolean, onPress?: () => void, cover?: string | null) =>
    <Pressable key={key} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected, disabled }} disabled={disabled || !onPress} onPress={onPress} hitSlop={4}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40, maxWidth: '100%', paddingLeft: cover === undefined ? 14 : 5, paddingRight: 14,
        borderRadius: 20, borderWidth: 1, borderColor: selected ? 'transparent' : theme.line, backgroundColor: selected ? theme.text : pressed ? theme.hover : theme.raised, opacity: disabled ? 0.6 : 1 })}>
      {cover !== undefined && <View style={{ width: 30, height: 30, borderRadius: 6, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: theme.surface }}>
        {cover ? <Image source={{ uri: cover }} style={{ width: 30, height: 30 }} /> : <Disc size={16} color={theme.muted} />}
      </View>}
      <Text numberOfLines={1} style={{ flexShrink: 1, color: selected ? theme.background : theme.muted, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale, fontWeight: '700' }}>{label}</Text>
    </Pressable>;
  return <View style={{ gap: 8 }}>
    <Text style={{ color: theme.faint, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale, fontWeight: '700' }}>album</Text>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {chip('none', noneLabel, !target && !loose, () => onChange(undefined))}
      {!!loose && chip('loose', loose, !target)}
      {shown.map(pick => chip(pick.uri, pick.name, target?.uri === pick.uri, () => onChange(pick), pick.cover ?? null))}
      {albums.length > SHOWN && chip('more', expanded ? 'fewer' : `${albums.length - SHOWN} more`, false, () => setExpanded(value => !value))}
    </View>
  </View>;
}
