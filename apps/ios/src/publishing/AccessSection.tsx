import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, TextInput, View, type TextInputInstance } from 'react-native';
import { CHOICES, audienceOf, chosen, keepWays, lastChoice, pickAlone, pickChoice, type Choice } from '@plyr/next-core/access/audience';
import { formatPrice } from '@plyr/next-core/access/policy';
import { formatProvider, providerName, type StoreProduct } from '@plyr/next-core/access/providers';
import { NO_STORES, productLine, productsFor, singleInstead, singleInsteadLine, type MyStores } from '@plyr/next-core/access/stores';
import { accessProblem, downloadChoices, downloadsFor, onlyYou, sameProduct, sellProblem, setReceipt, setWay, wayProblem, type AccessDraft, type UploadOptions, type WayDraft } from '@plyr/next-core/publishing/upload-access';
import { useAppearance } from '../appearance';
import { Action, InlineLink, inputFontSize } from '../controls';
import { CaretDown, Check, Globe, Lock, Plus, Tag, UserCircle, Users, Remove, Supporter, type Icon } from '../icons';
import { Sheet } from '../Sheet';
import { Text } from '../Text';
import { myStores } from '../access/stores';
import { useRadioGroup } from '../behaviors/use-radio-group';
import { FieldError, SwitchRow } from './UploadPieces';

const ICONS: Record<Choice, Icon> = { bought: Tag, supporter: Supporter, signedIn: UserCircle, members: Users };

/** who can listen, one list: everyone or only you on their own, or any mix of the people between them. the same section in upload, album upload and edit track. */
export function AccessSection({ access, onChange, options, onOptions, plyrStorage, needsSettings, title, disabled, checked, needsSignIn, selling = true, warning, locked, returnTo = '/upload', album, shared = !!album, dense, onStores }: {
  access: AccessDraft; onChange: (access: AccessDraft) => void; title: string;
  options: UploadOptions; onOptions: (options: UploadOptions) => void;
  /** a new upload going to plyr.fm storage, which takes it only with downloads on; once it's up they can change */ plyrStorage?: boolean; /** sign in again before buy links can save */ needsSettings?: boolean;
  disabled?: boolean; /** show each way's problem, after a submit tried */ checked?: boolean; /** sign in again before this kind of track can publish */ needsSignIn?: boolean;
  /** offer "where else you sell it"; edit track leaves it to the selling settings */ selling?: boolean;
  /** what saving this choice does to people who could listen before */ warning?: string; /** why who can listen can't change for this track */ locked?: string;
  /** where sign in again comes back to */ returnTo?: string;
  /** its tracks' titles, when the choice is for a whole new album; `title` is then the album's name */ album?: string[];
  /** this choice opens other tracks too, so a single isn't offered as a way into all of them */ shared?: boolean;
  /** shorter rows, for a form that has more under it */ dense?: boolean;
  /** what the artist sells, once read */ onStores?: (stores: MyStores) => void;
}) {
  const theme = useAppearance();
  const fields = useRef<Partial<Record<'members' | 'sell', TextInputInstance | null>>>({});
  const kept = useRef<WayDraft[]>([]);
  const audience = audienceOf(access);
  const [choosingDownloads, setChoosingDownloads] = useState(false);
  const [stores, setStores] = useState(NO_STORES);
  useEffect(() => {
    const controller = new AbortController();
    myStores(controller.signal).then(found => { setStores(found); onStores?.(found); }, () => {});
    return () => controller.abort();
  }, []);
  const purchase = access.ways.find((way): way is Extract<WayDraft, { kind: 'purchase' }> => way.kind === 'purchase');
  const members = access.ways.find((way): way is Extract<WayDraft, { kind: 'members' }> => way.kind === 'members');
  // a ticked product the shop no longer lists still shows, so it can be unticked
  const products = [...stores.products, ...access.ways.flatMap((way): StoreProduct[] => way.kind === 'receipt' && !stores.products.some(item => sameProduct(way, item))
    ? [{ provider: formatProvider(way.format)?.id ?? '', format: way.format, issuer: way.issuer, good: way.good, kind: 'bundle', title: 'a product no longer in your store', files: 0, forSale: false }] : [])];
  const ticked = (product: StoreProduct) => access.ways.some(way => sameProduct(way, product));
  // a bundle picked for a track that's also sold alone shuts out people who bought just the track
  const instead = shared ? undefined : singleInstead(products, products.filter(ticked), title);
  const pickSingle = () => instead && onChange(instead.bundles.reduce((next, bundle) => setReceipt(next, bundle, false), setReceipt(access, instead.single, true)));
  const offered = productsFor(products, title, ticked, shared);
  const priceProblem = checked && purchase ? wayProblem(purchase) : undefined;
  const membersProblem = checked && members ? wayProblem(members) : undefined;
  const boughtProblem = checked && access.bought && !access.ways.some(way => way.kind === 'purchase' || way.kind === 'receipt') ? accessProblem(access) : undefined;
  const downloads = downloadsFor(access, options.downloads, plyrStorage);
  const downloadRadio = useRadioGroup({ label: 'downloads', value: downloads, disabled: disabled || plyrStorage, onChange: value => { onOptions({ ...options, downloads: value }); setChoosingDownloads(false); } });
  const downloadTitle = downloadChoices(access).find(choice => choice.value === downloads)?.title;
  const sellIssue = checked ? sellProblem(options.sell) : undefined;
  const type = (size: number, color = theme.text, weight: '400' | '600' | '700' = '400') => ({ color, fontFamily: theme.fontFamily, fontSize: size * theme.scale, fontWeight: weight, lineHeight: size * 1.4 * theme.scale });
  const update = (way: WayDraft) => onChange({ ...access, ways: access.ways.map(item => item.kind === way.kind ? way : item) });
  function alone(value: 'everyone' | 'only-you') {
    kept.current = keepWays(kept.current, access);
    onChange(pickAlone(value));
  }
  function choose(choice: Choice, on: boolean) {
    kept.current = keepWays(kept.current, access);
    onChange(pickChoice(access, choice, on, { kept: kept.current, offered, title }));
    if (on && choice === 'members') setTimeout(() => fields.current.members?.focus(), 0);
  }
  const line = (bad: boolean) => [styles.line, { color: theme.text, fontFamily: theme.fontFamily, fontSize: inputFontSize(theme.scale), borderColor: bad ? theme.danger : theme.border }];
  const pill = (on: boolean, pressed = false) => [styles.pill, { backgroundColor: on ? theme.accent + '29' : pressed ? theme.hover : theme.raised }];
  const row = (label: string, Glyph: Icon, on: boolean, held: boolean, change: (on: boolean) => void) =>
    <Pressable accessibilityRole="checkbox" accessibilityLabel={label} accessibilityState={{ checked: on, disabled: disabled || !!locked || held }} aria-checked={on}
      disabled={disabled || !!locked || held} onPress={() => change(!on)} style={({ pressed }) => [styles.row, dense && styles.denseRow, { opacity: pressed ? 0.7 : 1 }]}>
      <View style={[styles.dot, dense && styles.denseDot, { backgroundColor: on ? theme.accent : theme.raised }]}><Glyph size={18} color={on ? theme.onAccent : theme.muted} /></View>
      <Text style={[type(16, on ? theme.text : theme.muted, '600'), { flex: 1 }]}>{label}</Text>
    </Pressable>;

  return <View style={[styles.card, { borderColor: theme.hairline, backgroundColor: theme.surface }]}>
    <Text accessibilityRole="header" style={[type(16, theme.text, '700'), { marginBottom: 6 }]}>who can listen</Text>
    {locked && <Text style={type(13, theme.muted)}>{locked}</Text>}
    {row('everyone', Globe, audience === 'everyone', audience === 'everyone', () => alone('everyone'))}
    {CHOICES.map(item => {
      const on = audience === 'supporters' && chosen(access, item.value);
      return <View key={item.value}>
        {row(item.title, ICONS[item.value], on, on && lastChoice(access, item.value), next => choose(item.value, next))}
        {on && item.value === 'bought' && <Under label="bought where?">
          {offered.map(product => {
            const picked = ticked(product);
            const said = `${productLine(product, formatPrice)} on ${providerName(product.provider)}`;
            return <Pressable key={product.issuer + product.good} accessibilityRole="checkbox" accessibilityLabel={`${product.title}, ${said}`} accessibilityState={{ checked: picked, disabled }} aria-checked={picked}
              disabled={disabled} onPress={() => onChange(setReceipt(access, product, !picked))} style={({ pressed }) => pill(picked, pressed)}>
              <Text numberOfLines={1} style={[type(14, picked ? theme.accent : theme.muted, '600'), { flexShrink: 1 }]}>{product.title}</Text>
              <Text style={type(13, picked ? theme.accent : theme.muted)}>{said}</Text>
            </Pressable>;
          })}
          {purchase && <View style={pill(true)}>
            <Text style={type(14, theme.accent, '600')}>plyr.fm $</Text>
            <TextInput accessibilityLabel="price, in US dollars" value={purchase.price} placeholder="5" placeholderTextColor={theme.faint} keyboardType="decimal-pad" editable={!disabled}
              onChangeText={price => update({ kind: 'purchase', price })} style={{ minWidth: 40, color: theme.accent, fontFamily: theme.fontFamily, fontSize: inputFontSize(theme.scale) }} />
            <Pressable accessibilityRole="button" accessibilityLabel="stop selling on plyr.fm" disabled={disabled} hitSlop={12} onPress={() => onChange(setWay(access, 'purchase', false))}><Remove size={16} color={theme.accent} /></Pressable>
          </View>}
          {!!stores.open.length && !stores.stores.length && <Text style={type(14, theme.muted)}><InlineLink href="/get-paid">connect your store</InlineLink></Text>}
          {instead && <Text style={type(13, theme.muted)}>{singleInsteadLine(instead, formatPrice)} <Text accessibilityRole="button" disabled={disabled} onPress={pickSingle} style={{ color: theme.accent, textDecorationLine: 'underline' }}>pick it</Text></Text>}
          {priceProblem && <FieldError>{priceProblem}</FieldError>}
          {boughtProblem && <FieldError>{boughtProblem}</FieldError>}
        </Under>}
        {on && item.value === 'members' && members && <Under label="people you name">
          <TextInput ref={node => { fields.current.members = node; }} accessibilityLabel="people you name" value={members.people}
            placeholder="handles, shown publicly" placeholderTextColor={theme.faint} autoCapitalize="none" autoCorrect={false} editable={!disabled}
            onChangeText={people => update({ kind: 'members', people })} style={[line(!!membersProblem), { minWidth: '100%' }]} />
          {membersProblem && <FieldError>{membersProblem}</FieldError>}
        </Under>}
      </View>;
    })}
    {!album && row('only you', Lock, audience === 'only-you', audience === 'only-you', () => alone('only-you'))}
    {warning && <View accessibilityRole="alert" style={[styles.warning, { backgroundColor: theme.danger + '14' }]}><Text style={type(14, theme.text)}>{warning}</Text></View>}
    {needsSignIn && <View style={{ gap: 8, marginTop: 8 }}>
      <FieldError>sign in again to allow this. what you typed stays here.</FieldError>
      <Action label="Sign in again" href={{ pathname: '/login', params: { return_to: returnTo } }} />
    </View>}
    {!onlyYou(access) && <View style={[styles.more, { borderTopColor: theme.line }]}>
      <View style={styles.setting}><View style={{ flex: 1 }}><SwitchRow label="show in feeds" value={options.listed} onChange={listed => onOptions({ ...options, listed })} disabled={disabled} /></View></View>
      <Pressable accessibilityRole="button" accessibilityLabel={`downloads: ${downloadTitle}`} accessibilityState={{ disabled: disabled || plyrStorage }} disabled={disabled || plyrStorage}
        onPress={() => setChoosingDownloads(true)} style={({ pressed }) => [styles.setting, { opacity: pressed ? 0.7 : 1 }]}>
        <Text style={type(15, theme.text, '700')}>downloads</Text>
        <View style={styles.value}><Text numberOfLines={1} style={[type(15, theme.muted), { flexShrink: 1 }]}>{downloadTitle}</Text>{!plyrStorage && <CaretDown size={15} color={theme.muted} />}</View>
      </Pressable>
      {selling && (options.sell ? <>
        <View style={styles.setting}>
          <TextInput ref={node => { fields.current.sell = node; }} accessibilityLabel="where else you sell it, a link" value={options.sell.url} placeholder="https://you.bandcamp.com/track/…"
            placeholderTextColor={theme.faint} keyboardType="url" autoCapitalize="none" autoCorrect={false} editable={!disabled}
            onChangeText={url => onOptions({ ...options, sell: { ...options.sell!, url } })} style={[line(!!sellIssue), { flexBasis: 0, minWidth: 0 }]} />
          <Pressable accessibilityRole="button" accessibilityLabel="remove where else you sell it" disabled={disabled} hitSlop={13} onPress={() => onOptions({ ...options, sell: undefined })}><Remove size={18} color={theme.muted} /></Pressable>
        </View>
        {sellIssue && <FieldError>{sellIssue}</FieldError>}
        {needsSettings && <><FieldError>sign in again to save buy links.</FieldError><Action label="Sign in again" href={{ pathname: '/login', params: { return_to: returnTo } }} /></>}
      </> : <Pressable accessibilityRole="button" accessibilityLabel="add where else you sell it" disabled={disabled}
        onPress={() => { onOptions({ ...options, sell: { url: '' } }); setTimeout(() => fields.current.sell?.focus(), 0); }} style={({ pressed }) => [styles.setting, { opacity: pressed ? 0.7 : 1 }]}>
        <Text style={type(15, theme.text, '700')}>where else you sell it</Text><Plus size={18} color={theme.muted} />
      </Pressable>)}
    </View>}
    <Sheet title="downloads" visible={choosingDownloads} close={() => setChoosingDownloads(false)}>
      <View {...downloadRadio.group} style={{ paddingBottom: 12 }}>
        {downloadChoices(access).map(choice => <Pressable key={choice.value} {...downloadRadio.option(choice.value)} style={({ pressed }) => [styles.setting, { minHeight: 52, opacity: pressed ? 0.7 : 1 }]}>
          <Text style={[type(16, theme.text, '600'), { flex: 1 }]}>{choice.title}</Text>{downloads === choice.value && <Check size={20} color={theme.accent} />}
        </Pressable>)}
      </View>
    </Sheet>
  </View>;
}

/** what a picked choice needs, lined up with its words */
function Under({ label, children }: { label: string; children: ReactNode }) {
  return <View accessibilityLabel={label} style={styles.under}>{children}</View>;
}

const styles = StyleSheet.create({
  card: { padding: 16, borderRadius: 14, borderWidth: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 54 },
  dot: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  denseRow: { minHeight: 44 },
  denseDot: { width: 34, height: 34, borderRadius: 17 },
  // a margin, not padding: children's 100% widths count padding as room
  under: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginLeft: 54, paddingTop: 2, paddingBottom: 10 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, maxWidth: '100%', paddingHorizontal: 16, borderRadius: 22 },
  line: { flexGrow: 1, flexShrink: 1, minHeight: 44, borderBottomWidth: 1 },
  warning: { marginTop: 8, padding: 12, borderRadius: 12 },
  more: { marginTop: 8, paddingTop: 8, borderTopWidth: 1 },
  setting: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 48 },
  value: { flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 1 },
});
