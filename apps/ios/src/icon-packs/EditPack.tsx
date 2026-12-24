import { useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, useWindowDimensions, View, type ScrollViewInstance } from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { ICON_SLOTS, iconLabel, missingPair, saveIconPack } from '@plyr/next-core/icon-packs';
import { ICON_GROUPS, type SwappableIcon } from '@plyr/next-core/icons';
import { sayFailure } from '@plyr/next-core/plain-error';
import { useAppearance } from '../appearance';
import { authorizeIconPacks, signInCancelled, useAuth } from '../auth';
import { getAuth } from '../auth-state';
import { Heading, Status } from '../CatalogPieces';
import { Action, Copy, inputFontSize, Page } from '../controls';
import { CaretLeft, CaretRight, Trash } from '../icons';
import { PlayerControl } from '../PlayerControl';
import { shareLink } from '../ShareLink';
import { Sheet } from '../Sheet';
import { Text, useTextStyle } from '../Text';
import { Drawing } from './Drawing';
import { DrawingTray } from './DrawingTray';
import { OUR_ICONS } from './our-icons';
import { usePackEditor } from './use-pack-editor';
import { useWearing } from './use-wearing';
import { OurIcons } from './worn';

/** Every icon you can change on top, drawings for the chosen one below. The app wears each change as you make it. */
export function EditPack() {
  const theme = useAppearance();
  const router = useRouter();
  const auth = useAuth();
  const wide = useWindowDimensions().width >= 800;
  const editor = usePackEditor();
  const { wearPack, wearOurs } = useWearing();
  const [slot, setSlot] = useState<SwappableIcon>('home');
  // where the arrows are, even between two quick taps
  const at = useRef(slot);
  const [sheet, setSheet] = useState<'allow' | 'discard'>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  const allowed = useRef(false);
  const scroll = useRef<ScrollViewInstance>(null);
  const seen = useRef({ offset: 0, height: 0 });
  const groups = useRef(new Map<string, number>());
  const nameStyle = useTextStyle([styles.name, { color: theme.text, fontSize: inputFontSize(theme.scale) * 1.5 }]);
  if (!editor.editing) return <Page title="change icons">
    {editor.editing === null ? <><Copy>that icon pack is gone.</Copy><Action label="pick another" href="/icon-packs" /></> : <Status loading={!editor.failed} error={editor.failed} />}
  </Page>;

  const { id, draft: { name, icons } } = editor.editing;
  const picture = icons[slot], Ours = OUR_ICONS[slot];
  const other = missingPair(slot, item => !!icons[item]);
  const note = failed || (editor.stuck ? "this phone won't save your pack. share it before you leave." : other ? `${iconLabel(slot)} shows once ${iconLabel(other)} has a drawing too.` : 'pick an icon, then pick a drawing.');

  function choose(next: SwappableIcon) { at.current = next; setSlot(next); }

  /** the icon before or after, scrolled to if it's out of sight */
  function step(by: number) {
    const next = ICON_SLOTS[(ICON_SLOTS.indexOf(at.current) + by + ICON_SLOTS.length) % ICON_SLOTS.length];
    choose(next);
    const group = ICON_GROUPS.find(({ icons }) => (icons as readonly string[]).includes(next))!;
    const line = Math.floor((group.icons as readonly string[]).indexOf(next) / COLUMNS);
    const top = (groups.current.get(group.name) ?? 0) + line * CELL, { offset, height } = seen.current;
    if (top < offset || top + CELL * 1.5 > offset + height) scroll.current?.scrollTo({ y: Math.max(0, top - CELL / 2), animated: !theme.reduceMotion });
  }

  async function share() {
    setFailed('');
    if (!name.trim()) return setFailed('give your pack a name first.');
    if ([...name.trim()].length > 64) return setFailed('use up to 64 characters for the name.');
    if (!auth.did) return router.push({ pathname: '/login', params: { return_to: '/icon-packs/edit' } });
    if (!auth.iconPacks) return setSheet('allow');
    await publish();
  }

  async function permit() {
    setBusy(true);
    setFailed('');
    try { await authorizeIconPacks(); }
    catch (failure) { setFailed(signInCancelled(failure) ? '' : sayFailure(failure, "couldn't ask your account host. try again.")); return; }
    finally { setBusy(false); }
    allowed.current = true;
    setSheet(undefined);
  }

  /** iOS drops a share sheet opened while another sheet is closing, so sharing goes on once this one is gone */
  function goOn() {
    if (!allowed.current) return;
    allowed.current = false;
    void publish();
  }

  async function publish() {
    // not `auth`: allowing it a moment ago started a new session
    const { rpc, did } = getAuth();
    if (!rpc || !did || !editor.editing) return;
    setBusy(true);
    try {
      const uri = await saveIconPack(rpc, did, editor.editing.draft, (saved, doodle) => { void editor.set(saved, doodle); });
      editor.drop();
      wearPack(uri);
      const [, , maker, , rkey] = uri.split('/');
      router.replace({ pathname: '/icon-packs/[did]/[rkey]', params: { did: maker, rkey } });
      await shareLink(`/icon-packs/${maker}/${rkey}`);
    } catch (failure) { setFailed(sayFailure(failure, "couldn't share your pack. everything is still here. try again.")); }
    finally { setBusy(false); }
  }

  return <OurIcons value><View style={{ flex: 1, flexDirection: wide ? 'row' : 'column', backgroundColor: theme.background }}>
    <ScrollView ref={scroll} contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={styles.page} style={{ flex: 1 }} scrollEventThrottle={16}
      onScroll={event => { seen.current.offset = event.nativeEvent.contentOffset.y; }} onLayout={event => { seen.current.height = event.nativeEvent.layout.height; }}>
      <View style={styles.bar}>
        <TextInput accessibilityLabel="pack name" value={name} onChangeText={value => void editor.change({ name: value })} returnKeyType="done" selectTextOnFocus style={nameStyle} />
        {id ? <PlayerControl icon={Trash} label="delete these changes" onPress={() => setSheet('discard')} /> : null}
        {id ? <Action primary label={busy ? 'sharing…' : 'share'} disabled={busy || !Object.keys(icons).length} onPress={() => void share()} /> : null}
      </View>
      <Copy live={!!failed}>{note}</Copy>
      {ICON_GROUPS.map(group => <View key={group.name} onLayout={event => { groups.current.set(group.name, event.nativeEvent.layout.y); }}>
        <Heading>{group.name}</Heading>
        <View style={styles.cells}>{group.icons.map(item => {
          const drawn = icons[item], Plain = OUR_ICONS[item];
          return <View key={item} style={styles.cell}><Pressable accessibilityRole="button" accessibilityLabel={`change ${iconLabel(item)}`} accessibilityState={{ selected: slot === item }} onPress={() => choose(item)}
            style={({ pressed }) => [styles.icon, { borderColor: slot === item ? theme.accent : theme.line, borderWidth: slot === item ? 2 : 1, backgroundColor: drawn || pressed ? theme.surface : 'transparent' }]}>
            {drawn ? <Drawing picture={drawn} slot={item} size={42} /> : <Plain size={26} color={theme.muted} fill={item === 'liked' ? theme.muted : 'none'} />}
            <Text numberOfLines={1} style={{ color: drawn ? theme.text : theme.muted, fontSize: 12 * theme.scale }}>{iconLabel(item)}</Text>
          </Pressable></View>;
        })}</View>
      </View>)}
    </ScrollView>
    <View accessibilityLabel={`drawings for ${iconLabel(slot)}`} style={[styles.tray, wide ? styles.side : styles.below, { backgroundColor: theme.surface, borderColor: theme.line }]}>
      <View style={styles.chosen}>
        {picture ? <Drawing picture={picture} slot={slot} size={32} /> : <Ours size={24} color={theme.text} fill={slot === 'liked' ? theme.text : 'none'} />}
        <View style={{ flex: 1 }}><Heading>{iconLabel(slot)}</Heading></View>
        <PlayerControl icon={CaretLeft} label="previous icon" onPress={() => step(-1)} />
        <PlayerControl icon={CaretRight} label="next icon" onPress={() => step(1)} />
      </View>
      {/* its own measure of the tab bar and mini player, so bright drawings stop above them */}
      <SafeAreaProvider><SafeAreaView edges={['bottom']} style={{ flex: 1 }}><DrawingTray did={auth.did} slot={slot} current={picture} onPick={drawing => { setFailed(''); void editor.set(slot, drawing); }} /></SafeAreaView></SafeAreaProvider>
    </View>
    <Sheet title="one more permission" visible={sheet === 'allow'} onDismiss={goOn} close={() => { if (!busy) setSheet(undefined); }}>
      <Copy>plyr.fm needs your ok to add drawings and icon packs to your account. your pack will be here when you come back.</Copy>
      {failed ? <Copy live>{failed}</Copy> : null}
      <Action primary label={busy ? 'opening…' : 'continue'} disabled={busy} onPress={() => void permit()} />
    </Sheet>
    {sheet === 'discard' ? <Sheet title="delete these changes?" close={() => setSheet(undefined)}>
      <Copy>you'll go back to plyr.fm's icons. anything you already shared stays.</Copy>
      <Action primary destructive label="delete" onPress={() => { editor.drop(); wearOurs(); setSheet(undefined); router.dismissTo('/icon-packs'); }} />
    </Sheet> : null}
  </View></OurIcons>;
}

const COLUMNS = 4, CELL = 88;
const styles = StyleSheet.create({
  page: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 24, gap: 14 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  name: { flex: 1, minWidth: 0, minHeight: 48, fontWeight: '700' },
  cells: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -4, paddingTop: 8 },
  cell: { width: `${100 / COLUMNS}%`, height: CELL, padding: 4 },
  icon: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 4, borderRadius: 14, paddingHorizontal: 4 },
  tray: { overflow: 'hidden' },
  below: { height: '50%', borderTopWidth: 1, borderTopLeftRadius: 22, borderTopRightRadius: 22 },
  side: { width: 380, borderLeftWidth: 1 },
  chosen: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 18, paddingRight: 8, paddingTop: 6 },
});
