import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { accountDoodles, doodleImage, exploreDoodles, hasDoodlePad, iconLabel, PLYR_DID, settleDoodle, type Doodle, type FreshDoodle } from '@plyr/next-core/icon-packs';
import type { SwappableIcon } from '@plyr/next-core/icons';
import { sayFailure } from '@plyr/next-core/plain-error';
import { useFaces } from '../account/faces';
import { useAppearance } from '../appearance';
import { ScrollEdgeProvider, useScrollEdge } from '../behaviors/scroll-edge';
import { Status, usePages } from '../CatalogPieces';
import { Copy } from '../controls';
import { PencilSimple } from '../icons';
import { LoadMore } from '../LoadMore';
import { useAppPreferences } from '../preference-context';
import { Text } from '../Text';
import { DrawingPad } from './DrawingPad';
import { paint } from './paint';
import { OUR_ICONS } from './our-icons';

type Shelf = 'yours' | 'everyone' | 'plyr.fm';
type Current = Doodle | FreshDoodle | undefined;

/** any drawing in doodl, or a new one from doodl's own pad */
export function DrawingTray({ did, slot, current, onPick }: { did: string | null; slot: SwappableIcon; current: Current; /** nothing goes back to plyr.fm's */ onPick: (drawing?: Doodle | FreshDoodle) => void }) {
  const theme = useAppearance();
  const [shelf, setShelf] = useState<Shelf>(did ? 'yours' : 'everyone');
  const [canDraw, setCanDraw] = useState(false);
  const [drawing, setDrawing] = useState(false);
  useEffect(() => { void hasDoodlePad().then(setCanDraw); }, []);
  const Ours = OUR_ICONS[slot];
  return <>
    <View style={styles.shelves} accessibilityLabel="whose drawings">
      {(did ? ['yours', 'everyone', 'plyr.fm'] as const : ['everyone', 'plyr.fm'] as const).map(name =>
        <Pressable key={name} accessibilityRole="button" accessibilityState={{ selected: shelf === name }} onPress={() => setShelf(name)} style={[styles.shelf, shelf === name && { backgroundColor: theme.raised }]}>
          <Text style={{ color: shelf === name ? theme.accent : theme.muted, fontSize: 15 * theme.scale, fontWeight: shelf === name ? '600' : '400' }}>{name}</Text>
        </Pressable>)}
    </View>
    <Drawings key={shelf} shelf={shelf} did={did} slot={slot} current={current} onPick={onPick}>
      {canDraw ? <Tile label="draw one" onPress={() => setDrawing(true)}><PencilSimple size={22} color={theme.text} /></Tile> : null}
      <Tile label="plyr.fm's" selected={!current} onPress={() => onPick()}><Ours size={22} color={theme.text} fill={slot === 'liked' ? theme.text : 'none'} /></Tile>
    </Drawings>
    {drawing ? <DrawingPad title={`draw ${iconLabel(slot)}`} close={() => setDrawing(false)} onDrawn={made => { setDrawing(false); onPick(made); }} /> : null}
  </>;
}

function Tile({ label, selected, onPress, children }: { label: string; selected?: boolean; onPress: () => void; children: ReactNode }) {
  const theme = useAppearance();
  return <View style={styles.cell}><Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected }} onPress={onPress}
    style={({ pressed }) => [styles.tile, { borderColor: selected ? theme.accent : theme.line, borderWidth: selected ? 2 : 1, opacity: pressed ? 0.6 : 1 }]}>
    {children}
    <Text numberOfLines={1} style={{ color: theme.text, fontSize: 13 * theme.scale }}>{label}</Text>
  </Pressable></View>;
}

function Drawings({ shelf, did, slot, current, onPick, children }: { shelf: Shelf; did: string | null; slot: SwappableIcon; current: Current; onPick: (drawing: Doodle) => void; children: ReactNode }) {
  const theme = useAppearance();
  const { props, edge } = useScrollEdge();
  const { preferences } = useAppPreferences();
  const [picking, setPicking] = useState('');
  const [failed, setFailed] = useState('');
  const pages = usePages<Doodle>(useCallback(async cursor => {
    const page = await (shelf === 'everyone' ? exploreDoodles(cursor) : accountDoodles(shelf === 'yours' && did ? did : PLYR_DID, cursor));
    return { object: 'list' as const, data: page.doodles, has_more: !!page.cursor, next_cursor: page.cursor };
  }, [shelf, did]));
  const doodles = [...new Map(pages.data.map(doodle => [doodle.drawing.uri, doodle])).values()];
  const faces = useFaces(shelf === 'everyone' ? [...new Set(doodles.map(doodle => doodle.did))] : []);
  const using = current && 'drawing' in current ? current.drawing.uri : '';

  async function pick(doodle: Doodle) {
    setPicking(doodle.drawing.uri);
    setFailed('');
    try {
      const settled = await settleDoodle(doodle);
      if (!settled) setFailed('that drawing was just deleted. pick another.');
      // painted first, so a pick is only taken once there's something to show
      else if (await paint(settled, slot, preferences)) onPick(settled);
      else setFailed('that drawing is blank. pick another.');
    } catch (failure) { setFailed(sayFailure(failure, "couldn't get that drawing. try again.")); }
    finally { setPicking(''); }
  }

  return <>
    {failed ? <View style={styles.failed}><Copy live>{failed}</Copy></View> : null}
    <ScrollView {...props} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.drawings}>
      <ScrollEdgeProvider edge={edge}>
        <View style={styles.grid}>
          {children}
          {doodles.map(doodle => {
            const { uri } = doodle.drawing, on = uri === using, maker = faces[doodle.did]?.name;
            return <View key={uri} style={styles.cell}>
              <Pressable accessibilityRole="button" accessibilityLabel={`use ${doodle.name || 'this drawing'}${shelf === 'everyone' && maker ? ` by ${maker}` : ''}`} accessibilityState={{ selected: on, busy: picking === uri }}
                disabled={!!picking} onPress={() => void pick(doodle)}
                style={({ pressed }) => [styles.tile, styles.paper, on && { borderColor: theme.accent, borderWidth: 2 }, { opacity: pressed || picking === uri ? 0.6 : 1 }]}>
                <Image source={{ uri: doodleImage(doodle.did, doodle.image, 160) }} resizeMode="contain" style={styles.picture} />
              </Pressable>
            </View>;
          })}
        </View>
        <Status loading={pages.loading} error={pages.error} retry={pages.more} empty={!pages.data.length ? shelf === 'yours' ? "you haven't drawn anything in doodl yet." : 'nothing here yet.' : undefined} />
        <LoadMore more={pages.cursor} loading={pages.loading} error={pages.error} load={pages.more} />
      </ScrollEdgeProvider>
    </ScrollView>
  </>;
}

const styles = StyleSheet.create({
  shelves: { flexDirection: 'row', gap: 4, paddingHorizontal: 12, paddingBottom: 8 },
  shelf: { minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 14 },
  failed: { paddingHorizontal: 18, paddingBottom: 8 },
  drawings: { paddingHorizontal: 12, paddingBottom: 16, gap: 12 },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  cell: { width: '25%', aspectRatio: 1, padding: 4 },
  tile: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 5, borderRadius: 14, borderWidth: 1 },
  // drawings are made on paper, so they're shown on it in either theme
  paper: { backgroundColor: '#f6f5f2', borderColor: '#e1e1e1', padding: 8 },
  picture: { width: '100%', height: '100%' },
});
