import { sayFailure } from '@plyr/next-core/plain-error';
import { Link } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import type { Track } from '@plyr/next-core/api';
import { MAX_COMMENT_BYTES } from '@plyr/next-core/track-comments';
import { useAppearance } from './appearance';
import { useAuth } from './auth';
import { clock } from '@plyr/next-core/chapters';
import { inputFontSize } from './controls';
import { ArrowUp } from './icons';
import { Text } from './Text';
import { toast } from './toast';
import { addComment, useCommentDraft, useKnownComments } from './track-comments';

const bytes = (text: string) => new TextEncoder().encode(text).length;

/** A comment pinned to a moment. The time follows playback until you start typing, then holds; tap it to catch up to now.
 *  What you wrote stays with its track through a failed send, a closed sheet and the next song. */
export function CommentComposer({ track, positionMs, returnTo }: { track: Track; positionMs: number; returnTo: string }) {
  const theme = useAppearance();
  const auth = useAuth();
  const [{ text, at: pinned }, write] = useCommentDraft(track.id);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const [focused, setFocused] = useState(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const { enabled } = useKnownComments(track.id);
  const moment = pinned ?? positionMs;
  const size = bytes(text.trim());
  const tooLong = size > MAX_COMMENT_BYTES;
  const ready = !!text.trim() && !tooLong && !sending;
  const frame = { borderColor: focused ? theme.accent : theme.border, backgroundColor: theme.background };
  // Only artists who turned comments on get a composer.
  if (!enabled) return null;
  if (!auth.did || !auth.commenting) {
    return <Link href={{ pathname: '/login', params: { return_to: returnTo } }} asChild>
      <Pressable accessibilityRole="link" accessibilityLabel={auth.did ? 'Reconnect to comment' : 'Sign in to comment'} style={StyleSheet.flatten([styles.frame, frame])}>
        {({ hovered }: { pressed: boolean; hovered?: boolean }) => <Text style={{ color: hovered ? theme.text : theme.muted, fontSize: 14 * theme.scale, paddingHorizontal: 10, flexShrink: 1 }}>
          {auth.did ? 'reconnect to comment' : 'sign in to comment'}
        </Text>}
      </Pressable>
    </Link>;
  }
  async function send() {
    if (!ready) return;
    setSending(true);
    setError(undefined);
    try {
      await addComment(track, text.trim(), moment);
      toast.success(`commented at ${clock(moment / 1000)}`);
    } catch (cause) {
      if (live.current) setError(sayFailure(cause, 'couldn’t post your comment. try again.'));
      else toast.error(`couldn’t post your comment. it’s kept on ${track.metadata.title}.`);
    } finally {
      setSending(false);
    }
  }
  return <View style={{ gap: 6 }}>
    <View style={[styles.frame, frame, { paddingLeft: 14 }]}>
      <TextInput value={text} accessibilityLabel={`Comment at ${clock(moment / 1000)}`} placeholder={`comment at ${clock(moment / 1000)}`} placeholderTextColor={theme.faint}
        onChangeText={next => { write({ text: next, at: next ? pinned ?? positionMs : undefined }); setError(undefined); }}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} onSubmitEditing={() => void send()} returnKeyType="send" submitBehavior="submit"
        editable={!sending} maxLength={MAX_COMMENT_BYTES * 2}
        style={[styles.input, { color: theme.text, fontFamily: theme.fontFamily, fontSize: inputFontSize(theme.scale) }]} />
      {/* the placeholder names the moment while empty; once there is a draft the chip holds it, sitting right so the text never shifts */}
      {!!text && <Pressable accessibilityRole="button" accessibilityLabel={`Comment at ${clock(moment / 1000)}, move to now`}
        onPress={() => write({ text, at: positionMs })} style={[styles.chip, { backgroundColor: `${theme.accent}22` }]}>
        <Text style={[styles.chipText, { color: theme.accent, fontSize: 13 * theme.scale }]}>at {clock(moment / 1000)}</Text>
      </Pressable>}
      <Pressable accessibilityRole="button" accessibilityLabel="Post comment" accessibilityState={{ disabled: !ready, busy: sending }} disabled={!ready}
        onPress={() => void send()} style={[styles.send, { backgroundColor: ready ? theme.accent : theme.raised }]}>
        <ArrowUp size={16} color={ready ? theme.onAccent : theme.faint} weight="bold" />
      </Pressable>
    </View>
    {(error || tooLong) && <Text accessibilityLiveRegion="polite" style={{ color: theme.danger, fontSize: 13 * theme.scale, paddingHorizontal: 12 }}>
      {tooLong ? `that’s ${size - MAX_COMMENT_BYTES} characters too long` : error}
    </Text>}
  </View>;
}

const styles = StyleSheet.create({
  frame: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, borderWidth: 1, borderRadius: 22, paddingHorizontal: 5 },
  chip: { borderRadius: 16, paddingHorizontal: 10, paddingVertical: 5, minHeight: 30, justifyContent: 'center' },
  chipText: { fontWeight: '600', fontVariant: ['tabular-nums'] },
  input: { flex: 1, minWidth: 0, minHeight: 40, paddingVertical: 8, outlineStyle: 'none' } as object,
  send: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
});
