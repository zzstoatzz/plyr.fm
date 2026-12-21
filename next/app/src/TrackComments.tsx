import { Link } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import type { Track, TrackComment } from '@plyr/next-core/api';
import { useAppearance } from './appearance';
import { useAuth } from './auth';
import { Cover } from './CatalogPieces';
import { clock } from '@plyr/next-core/chapters';
import { CommentComposer } from './CommentComposer';
import { timeAgo } from './home-state';
import { DotsThree, Trash } from './icons';
import { usePlayback, usePlaybackTime } from './playback';
import { PREVIEW_ROWS, commentAuthor, commentRows, emojiOnly, reachedComments } from '@plyr/next-core/timed-comments';
import { Prose, Text } from './Text';
import { toast } from './toast';
import { removeComment, useTrackComments } from './track-comments';
import { useBlocked } from './moderation/blocking';
import { ReportForm, reportTitle } from './moderation/ReportForm';
import { BlockRow, ReportRow } from './moderation/SafetyRows';
import { Sheet } from './Sheet';
import { ActionRow } from './ActionRow';

export function TrackComments({ track, heading = true }: { track: Track; heading?: boolean }) {
  const theme = useAppearance();
  const player = usePlayback();
  const all = useTrackComments(track.id);
  const blocked = useBlocked();
  const [everything, setEverything] = useState(false);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const comments = blocked.size ? { ...all, comments: all.comments.filter(comment => !blocked.has(comment.author.did)) } : all;
  const current = player.current?.id === track.id;
  const time = usePlaybackTime(current);
  const positionMs = current ? (player.seekPreview ?? time) * 1000 : 0;
  const seek = current && player.status.isLoaded && player.canSeek ? player.seek : undefined;
  const passing = current && player.status.playing
    ? reachedComments(comments.comments, comment => comment.timestamp_ms, positionMs, undefined, 1)[0] : undefined;
  const count = comments.comments.length;
  const rows = commentRows(comments.comments, comment => comment.timestamp_ms, comment => comment.text, comment => comment.record.uri)
    .flatMap(row => row.kind === 'pile' && opened.has(row.key) ? row.items.map(item => ({ kind: 'one' as const, key: item.record.uri, item })) : [row]);
  const shown = everything ? rows : rows.slice(0, PREVIEW_ROWS);
  // Comments are the artist's choice: no section at all until they've turned them on.
  if (!comments.enabled && !comments.error) return null;
  return <View style={styles.section}>
    {heading && <Text accessibilityRole="header" aria-level={2} style={{ color: theme.text, fontSize: 17 * theme.scale, fontWeight: '700' }}>
      comments{count ? <Text style={{ color: theme.faint, fontWeight: '400' }}> {count}</Text> : null}
    </Text>}
    <CommentComposer track={track} positionMs={positionMs} returnTo={`/track/${track.id}`} />
    {comments.error ? <View style={styles.status}>
        <Text style={{ color: theme.muted, fontSize: 14 * theme.scale }}>couldn’t load comments.</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Retry loading comments" onPress={comments.retry} style={styles.retry}>
          <Text style={{ color: theme.accent, fontSize: 14 * theme.scale, fontWeight: '600' }}>try again</Text>
        </Pressable>
      </View>
      : !count ? <Text style={{ color: theme.muted, fontSize: 14 * theme.scale }}>no comments yet.</Text>
      : <View>
        {shown.map(row => row.kind === 'one'
          ? <CommentRow key={row.key} track={track} comment={row.item} passing={row.item === passing} seek={seek} />
          : <PileRow key={row.key} items={row.items} text={row.text} at={row.at} passing={!!passing && row.items.includes(passing)} seek={seek}
            open={() => setOpened(keys => new Set([...keys, row.key]))} />)}
        {rows.length > shown.length && <Pressable testID="comments-show-all" accessibilityRole="button" onPress={() => setEverything(true)}
          style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.all, { backgroundColor: hovered ? theme.border : theme.raised }]}>
          <Text style={{ color: theme.text, fontSize: 14 * theme.scale, fontWeight: '600' }}>show all {count} comments</Text>
        </Pressable>}
      </View>}
  </View>;
}

/** The moment a comment is pinned to: plays from there when the track is loaded. */
function Stamp({ ms, name, seek }: { ms: number; name: string; seek?: (seconds: number) => void }) {
  const theme = useAppearance();
  const stamp = clock(ms / 1000);
  const text = <Text style={[styles.numeric, { color: seek ? theme.accent : theme.muted, fontSize: 13 * theme.scale, fontWeight: '700' }]}>{stamp}</Text>;
  return seek ? <Pressable accessibilityRole="button" accessibilityLabel={`Play from ${stamp}, comment by ${name}`} hitSlop={12} onPress={() => seek(ms / 1000)}>{text}</Pressable> : text;
}

function Said({ text, passing, whole }: { text: string; passing: boolean; whole?: boolean }) {
  const theme = useAppearance();
  const emoji = emojiOnly(text);
  return <Prose whole={whole} style={{ color: theme.text, fontSize: (emoji ? 30 : 16) * theme.scale, lineHeight: (emoji ? 33 : 22) * theme.scale, fontWeight: passing && !emoji ? '700' : '400' }}>{text}</Prose>;
}

function Face({ uri, passing }: { uri?: string | null; passing: boolean }) {
  const theme = useAppearance();
  return <View style={[styles.face, passing && { borderColor: theme.accent }]}><Cover uri={uri} size={32} round instant /></View>;
}

/** The same emoji left by several people at the same second; tap to see each of them. */
function PileRow({ items, text, at, passing, seek, open }: { items: TrackComment[]; text: string; at: number; passing: boolean; seek?: (seconds: number) => void; open: () => void }) {
  const theme = useAppearance();
  const names = items.slice(0, 2).map(commentAuthor);
  const who = items.length > 2 ? `${names.join(', ')} + ${items.length - 2}` : names.join(', ');
  return <View testID="comment-pile" style={styles.row}>
    <Pressable accessibilityRole="button" accessibilityLabel={`${items.length} people left ${text} at ${clock(at / 1000)}. Show each`} onPress={open} style={styles.stack}>
      {items.slice(0, 3).map((item, index) => <View key={item.record.uri} style={[styles.stacked, { left: index * 5, top: index * 4, borderColor: passing ? theme.accent : theme.background }]}>
        <Cover uri={item.author.avatar_url} size={22} round instant />
      </View>)}
    </Pressable>
    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
      <View style={styles.head}>
        <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.text, fontSize: 13 * theme.scale, fontWeight: '700' }}>{who}</Text>
        <Stamp ms={at} name={who} seek={seek} />
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={`Show everyone who left ${text}`} onPress={open} style={styles.pile}>
        <Said text={text} passing={passing} whole />
        <Text style={[styles.numeric, { color: theme.muted, fontSize: 15 * theme.scale, fontWeight: '700' }]}>× {items.length}</Text>
      </Pressable>
    </View>
  </View>;
}

function CommentRow({ track, comment, passing, seek }: { track: Track; comment: TrackComment; passing: boolean; seek?: (seconds: number) => void }) {
  const theme = useAppearance();
  const auth = useAuth();
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [menu, setMenu] = useState<'options' | 'report'>();
  const mine = auth.did === comment.author.did && auth.commenting;
  const stamp = clock(comment.timestamp_ms / 1000);
  const name = commentAuthor(comment);
  async function remove() {
    setDeleting(true);
    try {
      await removeComment(track.id, comment);
      toast.info(`deleted your comment at ${stamp}`);
    } catch {
      toast.error('couldn’t delete your comment. try again.');
      setDeleting(false);
      setConfirming(false);
    }
  }
  const profile = comment.author.handle ? { pathname: '/u/[handle]' as const, params: { handle: comment.author.handle } } : undefined;
  const nameStyle = { flexShrink: 1, color: theme.text, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale, fontWeight: '700' as const };
  return <View testID="comment-row" style={styles.row}>
    <Face uri={comment.author.avatar_url} passing={passing} />
    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
      <View style={styles.head}>
        {profile ? <Link href={profile} style={nameStyle} numberOfLines={1}>{name}</Link> : <Text numberOfLines={1} style={nameStyle}>{name}</Text>}
        <Stamp ms={comment.timestamp_ms} name={name} seek={seek} />
        <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.faint, fontSize: 13 * theme.scale }}>{timeAgo(comment.created_at)}</Text>
        {(mine || (!!auth.did && auth.did !== comment.author.did)) && <Pressable accessibilityRole="button" accessibilityLabel={`Options for ${mine ? 'your' : `${name}'s`} comment at ${stamp}`}
          onPress={() => setMenu('options')} style={styles.more}>
          {({ hovered }: { pressed: boolean; hovered?: boolean }) => <DotsThree size={18} color={hovered ? theme.text : theme.faint} weight="bold" />}
        </Pressable>}
      </View>
      <Said text={comment.text} passing={passing} />
      {confirming && <View style={styles.confirm}>
        <Text style={{ color: theme.muted, fontSize: 13 * theme.scale }}>delete this comment?</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={`Delete your comment at ${stamp}`} disabled={deleting} onPress={() => void remove()} style={styles.confirmAction}>
          <Text style={{ color: theme.danger, fontSize: 13 * theme.scale, fontWeight: '600' }}>{deleting ? 'deleting…' : 'delete'}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Keep it" disabled={deleting} onPress={() => setConfirming(false)} style={styles.confirmAction}>
          <Text style={{ color: theme.text, fontSize: 13 * theme.scale, fontWeight: '600' }}>keep</Text>
        </Pressable>
      </View>}
    </View>
    {menu === 'options' && <Sheet title={mine ? 'your comment' : `${name}'s comment`} close={() => setMenu(undefined)}>
      {mine ? <ActionRow icon={Trash} label="delete comment" onPress={() => { setMenu(undefined); setConfirming(true); }} />
        : <><ReportRow label="report this comment" onPress={() => setMenu('report')} />
          <BlockRow did={comment.author.did} name={name} done={() => setMenu(undefined)} /></>}
    </Sheet>}
    {menu === 'report' && <Sheet title={reportTitle('comment', name)} close={() => setMenu(undefined)}>
      <ReportForm subject={comment.record.uri} kind="comment" name={name} owner={name} done={() => setMenu(undefined)} />
    </Sheet>}
  </View>;
}

const styles = StyleSheet.create({
  section: { alignSelf: 'stretch', gap: 12, marginTop: 12 },
  numeric: { fontVariant: ['tabular-nums'] },
  status: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  retry: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 },
  row: { flexDirection: 'row', gap: 12, alignItems: 'flex-start', paddingVertical: 9 },
  face: { borderRadius: 20, borderWidth: 2, borderColor: 'transparent', margin: -2 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 20 },
  more: { marginLeft: 'auto', width: 44, height: 44, marginVertical: -12, marginRight: -12, alignItems: 'center', justifyContent: 'center' },
  stack: { width: 32, height: 32 },
  stacked: { position: 'absolute', borderRadius: 13, borderWidth: 2 },
  pile: { flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start' },
  confirm: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 2 },
  confirmAction: { minHeight: 32, justifyContent: 'center' },
  all: { minHeight: 44, marginTop: 6, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
});
