import { useEffect, useRef, useState } from 'react';
import { Keyboard, Pressable, ScrollView, View, type TextInputProps } from 'react-native';
import { useAppearance } from './appearance';
import { Cover } from './CatalogPieces';
import { Field } from './controls';
import { matchHandles, type HandleMatch as Actor } from './account/handle-typeahead';
import { X } from './icons';
import { Text } from './Text';


/** A handle field with matching accounts under it. Picking one fills the field; only the screen's own button starts sign-in. With `onPick`, picking is the whole answer. */
export function AccountPicker({ label, value, change, disabled, quiet, submit, autoFocus, onFocusChange, plain, onPick }: {
  label: string; value: string; disabled: boolean; change(value: string): void; submit(): void;
  /** the screen already knows who this is (a sign-in preview), so the list stays shut */
  quiet?: boolean; autoFocus?: TextInputProps['autoFocus'];
  onFocusChange?(focused: boolean): void;
  /** a search field in a sheet: the matches are the sheet's own list, not a dropdown on a form */
  plain?: boolean; onPick?(actor: Actor): void;
}) {
  const theme = useAppearance();
  const [focused, setFocused] = useState(false);
  const [actors, setActors] = useState<Actor[]>([]);
  // the handle that was just picked; the list stays shut until the field changes again
  const [picked, setPicked] = useState('');
  const blur = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(blur.current), []);
  const query = value.trim().replace(/^at:\/\//i, '').replace(/^@/, '');

  // suggestions stay up while the next answer is on its way, so the list never flashes empty between keystrokes
  useEffect(() => {
    if (query.length < 2 || query.startsWith('did:')) { setActors([]); return; }
    if (disabled || value === picked) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void matchHandles(query, controller.signal)
        .then(found => { if (!controller.signal.aborted) setActors(found); })
        .catch(() => {});
    }, 120);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, disabled, picked, value]);

  const visible = focused && !disabled && !quiet && value !== picked && actors.length > 0;
  function pick(actor: Actor) {
    clearTimeout(blur.current);
    if (onPick) { setActors([]); Keyboard.dismiss(); onPick(actor); return; }
    setPicked(actor.handle);
    change(actor.handle);
    Keyboard.dismiss();
  }

  return <View style={{ gap: 6 }}>
    <View>
    <Field label={label} plain={plain} style={{ paddingRight: 44 }} value={value} onChangeText={change} editable={!disabled} autoFocus={autoFocus}
      autoCapitalize="none" autoCorrect={false} autoComplete="off" textContentType="none" keyboardType="url" returnKeyType="go"
      placeholder={plain ? label : 'you.bsky.social'} accessibilityRole="combobox" aria-expanded={visible}
      onFocus={() => { clearTimeout(blur.current); setFocused(true); onFocusChange?.(true); }}
      onBlur={() => { blur.current = setTimeout(() => { setFocused(false); onFocusChange?.(false); }, 150); }}
      onSubmitEditing={submit} />
    {!!value && !disabled && <Pressable accessibilityRole="button" accessibilityLabel="clear handle" onPress={() => { setPicked(''); change(''); }}
      style={{ position: 'absolute', right: 0, bottom: 0, width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}>
      <X size={16} color={theme.muted} />
    </Pressable>}
    </View>
    {/* the list sits in the flow under the field, so a sheet or a short screen never clips it */}
    {visible && <ScrollView accessibilityRole="list" accessibilityLabel="matching accounts" keyboardShouldPersistTaps="handled" nestedScrollEnabled
      style={plain ? { maxHeight: 288, marginHorizontal: -8 } : { maxHeight: 288, borderWidth: 1, borderColor: theme.hairline, borderRadius: 10, backgroundColor: theme.background }}>
      {actors.map(actor => <Pressable key={actor.did} role="option"
        accessibilityLabel={actor.displayName ? `${actor.displayName}, @${actor.handle}` : `@${actor.handle}`}
        onPress={() => pick(actor)}
        style={({ pressed }) => ({ minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, paddingHorizontal: plain ? 8 : 12, borderRadius: plain ? 12 : 0,
          backgroundColor: pressed ? plain ? theme.hover : theme.surface : 'transparent' })}>
        <Cover round uri={actor.avatar} size={40} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          {actor.displayName
            ? <Text numberOfLines={1} style={{ color: theme.text, fontSize: 15 * theme.scale, fontWeight: '600' }}>{actor.displayName}</Text>
            : null}
          <Text numberOfLines={1} style={{ color: actor.displayName ? theme.muted : theme.text, fontSize: (actor.displayName ? 13 : 15) * theme.scale,
            fontWeight: actor.displayName ? '400' : '600' }}>@{actor.handle}</Text>
        </View>
      </Pressable>)}
    </ScrollView>}
  </View>;
}
