import { router } from 'expo-router';
import { useState } from 'react';
import { Image, Pressable, View } from 'react-native';
import Svg, { Circle, G } from 'react-native-svg';
import { ringArcs, type PillItem, type PillView } from '@plyr/next-core/job-pill';
import { useAppearance } from './appearance';
import { glassSurface } from './materials';
import { Text } from './Text';
import { jobPill, usePill, type PillCover } from './job-pill';
import { uploadQueue } from './publishing/upload-queue';

const AMBER = '#f2c078';

function coverUri(cover: PillCover | undefined) {
  return typeof cover === 'string' ? cover : cover?.uri;
}
// no picture yet: a tint from the name, so the same album always looks the same
function tint(name: string) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return `hsl(${Math.abs(hash) % 360}, 50%, 50%)`;
}

function Art({ view, size, round }: { view: PillView<PillCover>; size: number; round?: boolean }) {
  const uri = coverUri(view.covers[0]);
  const style = { width: size, height: size, borderRadius: round ? size / 2 : size * 0.2, backgroundColor: tint(view.title) };
  return uri ? <Image source={{ uri }} style={style} /> : <View style={style} />;
}

/** Background jobs as one pill: the cover ringed with progress, one arc per job. Tap opens the list. */
export function JobPill() {
  const view = usePill();
  const theme = useAppearance();
  const [open, setOpen] = useState(false);
  if (!view) return null;
  const label = { color: theme.text, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale, fontWeight: '700' as const };
  const quiet = { ...label, color: theme.muted, fontWeight: '500' as const };
  const surface = [glassSurface(theme), { boxShadow: theme.dark ? '0px 8px 24px #0000004d' : '0px 8px 24px #00000024' }];

  if (view.stage === 'finished') {
    return <View role="status" accessibilityLabel={view.announce} style={[...surface, { borderRadius: 18, flexDirection: 'row', alignItems: 'center', gap: 12, padding: 8, paddingRight: 10, maxWidth: '100%' }]}>
      <Art view={view} size={44} />
      <View style={{ flexShrink: 1 }}>
        <Text numberOfLines={1} style={label}>{view.title}</Text>
        <Text style={quiet}>up</Text>
      </View>
      {view.href && <Pressable accessibilityRole="link" onPress={() => router.navigate((view.total > 1 ? '/portal' : view.href) as never)}
        style={({ pressed }) => ({ backgroundColor: theme.accent, borderRadius: 999, paddingHorizontal: 14, minHeight: 36, justifyContent: 'center', opacity: pressed ? 0.8 : 1 })}>
        <Text style={{ ...label, color: theme.onAccent }}>open</Text>
      </Pressable>}
    </View>;
  }

  const ring = ringArcs(view.arcs, 18);
  // only queue jobs the queue can still stop; private saves and records being written finish
  const stoppable = view.items.filter(item => item.state !== 'done' && item.state !== 'problem' && uploadQueue.stoppable(item.id)).map(item => item.id);
  const amber = view.stage === 'problem';
  return <View style={{ alignItems: 'center', gap: 8, maxWidth: '100%' }}>
    <Pressable accessibilityRole="button" accessibilityLabel={view.announce} accessibilityState={{ expanded: open }} onPress={() => setOpen(value => !value)}
      style={({ pressed }) => [...surface, { borderRadius: 999, flexDirection: 'row', alignItems: 'center', gap: 8, height: 46, paddingLeft: 4, paddingRight: view.stage === 'leaving' ? 4 : 14, transform: [{ scale: pressed ? 0.97 : 1 }] }]}>
      <View style={{ width: 38, height: 38, alignItems: 'center', justifyContent: 'center', opacity: view.paused ? 0.45 : 1 }}>
        <Svg width={38} height={38} viewBox="0 0 40 40" style={{ position: 'absolute' }}>
          {ring.arcs.map((arc, index) => <G key={index}>
            <Circle cx={20} cy={20} r={18} fill="none" stroke={theme.dark ? '#ffffff2e' : '#00000024'} strokeWidth={3} strokeLinecap="round" strokeDasharray={`${arc.length} ${ring.circumference}`} rotation={arc.rotate} origin="20, 20" />
            {arc.filled > 0 && <Circle cx={20} cy={20} r={18} fill="none" stroke={arc.problem ? AMBER : theme.accent} strokeWidth={3} strokeLinecap="round" strokeDasharray={`${arc.filled} ${ring.circumference}`} rotation={arc.rotate} origin="20, 20" />}
          </G>)}
        </Svg>
        <Art view={view} size={27} round />
        {view.stage === 'leaving' && <View style={{ position: 'absolute', width: 27, height: 27, borderRadius: 14, backgroundColor: '#00000073', alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: '#fff', fontSize: 12, fontWeight: '700' }}>✓</Text></View>}
      </View>
      {view.stage !== 'leaving' && <Text numberOfLines={1} style={[view.paused ? quiet : label, amber && { color: AMBER }, { flexShrink: 1, fontVariant: ['tabular-nums'] }]}>{view.label}{amber && view.total > 1 ? ` · ${view.problems}` : ''}</Text>}
    </Pressable>
    {open && <View style={[...surface, { borderRadius: 16, padding: 12, width: 300, maxWidth: '100%', gap: 2 }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 6 }}>
        <Art view={view} size={40} />
        <Text numberOfLines={1} style={[label, { flex: 1 }]}>{view.title}</Text>
        {stoppable.length > 0 && <Chip label="stop" onPress={() => void uploadQueue.stop(stoppable.filter(id => uploadQueue.stoppable(id))).catch(() => undefined)} />}
        {view.stage !== 'going' && <Chip label="clear" onPress={() => { jobPill.dismiss(); setOpen(false); }} />}
      </View>
      {view.items.map((item, index) => <Row key={item.id} item={item} index={index} onFix={() => { setOpen(false); router.navigate('/upload'); }} />)}
    </View>}
  </View>;
}

function Chip({ label, onPress }: { label: string; onPress: () => void }) {
  const theme = useAppearance();
  return <Pressable accessibilityRole="button" onPress={onPress} hitSlop={6}
    style={({ pressed }) => ({ borderRadius: 999, paddingHorizontal: 12, minHeight: 32, justifyContent: 'center', backgroundColor: theme.dark ? '#ffffff14' : '#0000000d', opacity: pressed ? 0.7 : 1 })}>
    <Text style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale, fontWeight: '700' }}>{label}</Text>
  </Pressable>;
}

function Row({ item, index, onFix }: { item: PillItem<PillCover>; index: number; onFix: () => void }) {
  const theme = useAppearance();
  const text = { fontFamily: theme.fontFamily, fontSize: 14 * theme.scale };
  return <View accessible accessibilityLabel={item.detail ?? item.title} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 32 }}>
    <Text style={[text, { color: theme.muted, width: 22, fontSize: 12 * theme.scale, fontVariant: ['tabular-nums'] }]}>{String(index + 1).padStart(2, '0')}</Text>
    <Text numberOfLines={1} style={[text, { flex: 1, color: item.state === 'waiting' ? theme.muted : theme.text }]}>{item.title}</Text>
    {item.state === 'done' && <Text style={[text, { color: theme.accent, fontWeight: '700' }]}>✓</Text>}
    {item.state === 'problem' && <>
      <Text style={[text, { color: theme.dark ? AMBER : '#a35f00' }]}>{item.reason}</Text>
      <Pressable accessibilityRole="link" onPress={onFix} hitSlop={8}><Text style={[text, { color: theme.accent, fontWeight: '700' }]}>fix</Text></Pressable>
    </>}
    {(item.state === 'moving' || item.state === 'paused' || item.state === 'waiting') &&
      <Text style={[text, { color: theme.muted, fontSize: 12 * theme.scale, fontVariant: ['tabular-nums'] }]}>{item.state === 'paused' ? 'paused' : item.word ?? (item.state === 'waiting' ? '' : `${Math.round((item.progress ?? 0) * 100)}%`)}</Text>}
  </View>;
}
