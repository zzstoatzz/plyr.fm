import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Image, Pressable, StyleSheet, TextInput, View, type TextInputInstance } from 'react-native';
import { waysIn } from '@plyr/next-core/access/ways-in';
import { ALBUM_AUDIENCES, AUDIENCES, CHOICES, audienceOf, chosen, lastChoice, withAudience, type Audience, type Choice } from '@plyr/next-core/access/audience';
import { formatPrice } from '@plyr/next-core/access/policy';
import { formatProvider, providerName, type StoreProduct } from '@plyr/next-core/access/providers';
import { NO_STORES, productLine, productNote, productsFor, singleInstead, singleInsteadLine, type MyStores } from '@plyr/next-core/access/stores';
import { soldAloneLine } from '@plyr/next-core/publishing/album-access';
import { accessProblem, buyLinkFor, downloadChoices, downloadsFor, onlyYou, previewRules, sameProduct, sellProblem, setBuying, setReceipt, setWay, wayProblem, type AccessDraft, type UploadOptions, type WayDraft } from '@plyr/next-core/publishing/upload-access';
import { useAppearance } from '../appearance';
import { Action, InlineLink, inputFontSize } from '../controls';
import { ArrowSquareOut, Check, Globe, Info, MusicNote, Plus, Tag, UserCircle, X, type Icon } from '../icons';
import { Text } from '../Text';
import { myStores } from '../access/stores';
import { WaysInList } from '../access/WaysIn';
import type { MediaFile } from '../pds';
import { usePreviewUri } from './preview-uri';
import { useRadioGroup } from '../behaviors/use-radio-group';
import { FieldError, SwitchRow } from './UploadPieces';

const AUDIENCE_ICONS: Record<Audience, Icon> = { everyone: Globe, supporters: Tag, 'only-you': UserCircle };

/** who can listen: everyone, people you choose (a public listing with ways in), or only you. the same section in upload, album upload and edit track. */
export function AccessSection({ access, onChange, options, onOptions, plyrStorage, needsSettings, artist, title, artwork, disabled, checked, needsSignIn, selling = true, warning, locked, returnTo = '/upload', album, shared = !!album, onStores }: {
  access: AccessDraft; onChange: (access: AccessDraft) => void; artist: string; title: string; artwork: MediaFile | null;
  options: UploadOptions; onOptions: (options: UploadOptions) => void;
  /** plyr.fm storage serves the file openly, so downloads stay on */ plyrStorage?: boolean; /** sign in again before buy links can save */ needsSettings?: boolean;
  disabled?: boolean; /** show each way's problem, after a submit tried */ checked?: boolean; /** sign in again before this kind of track can publish */ needsSignIn?: boolean;
  /** offer "where else you sell it"; edit track leaves it to the selling settings */ selling?: boolean;
  /** what saving this choice does to people who could listen before */ warning?: string; /** why who can listen can't change for this track */ locked?: string;
  /** where sign in again comes back to */ returnTo?: string;
  /** its tracks' titles, when the choice is for a whole new album; `title` is then the album's name */ album?: string[];
  /** this choice opens other tracks too, so a single isn't offered as a way into all of them */ shared?: boolean;
  /** what the artist sells, once read */ onStores?: (stores: MyStores) => void;
}) {
  const theme = useAppearance();
  const cover = usePreviewUri(artwork);
  const fields = useRef<Partial<Record<'purchase' | 'members' | 'sell', TextInputInstance | null>>>({});
  const audience = audienceOf(access);
  const radio = useRadioGroup({ label: 'who can listen', value: audience, disabled: disabled || !!locked, onChange: value => onChange(withAudience(access, value)) });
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
  const alone = album && soldAloneLine(products, previewRules(access).map(way => way.rule), album);
  const pickSingle = () => instead && onChange(instead.bundles.reduce((next, bundle) => setReceipt(next, bundle, false), setReceipt(access, instead.single, true)));
  const priceProblem = checked && purchase ? wayProblem(purchase) : undefined;
  const membersProblem = checked && members ? wayProblem(members) : undefined;
  const boughtProblem = checked && access.bought && !access.ways.some(way => way.kind === 'purchase' || way.kind === 'receipt') ? accessProblem(access) : undefined;
  const boughtWhere = access.ways.flatMap(way => {
    if (way.kind === 'purchase') return ['on plyr.fm'];
    const item = way.kind === 'receipt' ? products.find(found => sameProduct(way, found)) : undefined;
    return item ? [`on ${providerName(item.provider)} · ${productLine(item, formatPrice)}`] : [];
  });
  const buy = buyLinkFor(options.sell);
  const preview = waysIn({ artist, rules: previewRules(access), offer: buy && { provider: 'link', subject: '', ...buy } });
  const downloads = downloadsFor(access, options.downloads, plyrStorage);
  const downloadRadio = useRadioGroup({ label: 'downloads', value: downloads, disabled: disabled || plyrStorage, onChange: value => onOptions({ ...options, downloads: value }) });
  const sellIssue = checked ? sellProblem(options.sell) : undefined;
  const type = (size: number, color = theme.text, weight: '400' | '600' | '700' = '400') => ({ color, fontFamily: theme.fontFamily, fontSize: size * theme.scale, fontWeight: weight, lineHeight: size * 1.4 * theme.scale });
  const update = (way: WayDraft) => onChange({ ...access, ways: access.ways.map(item => item.kind === way.kind ? way : item) });
  function choose(choice: Choice, on: boolean) {
    onChange(choice === 'bought' ? setBuying(access, on) : setWay(access, choice, on));
    if (on && choice === 'members') setTimeout(() => fields.current.members?.focus(), 0);
  }
  function checkout(on: boolean) {
    onChange(setWay(access, 'purchase', on));
    if (on) setTimeout(() => fields.current.purchase?.focus(), 0);
  }
  const input = (bad: boolean) => [styles.input, { color: theme.text, fontFamily: theme.fontFamily, fontSize: inputFontSize(theme.scale), borderColor: bad ? theme.danger : theme.border, backgroundColor: theme.background }];

  const tile = (item: typeof AUDIENCES[number]) => {
    const on = audience === item.value;
    const Glyph = AUDIENCE_ICONS[item.value];
    return <Pressable key={item.value} {...radio.option(item.value)}
      style={({ pressed }) => [styles.tile, { borderColor: on ? theme.accent : theme.line, backgroundColor: on ? theme.accent + '14' : pressed ? theme.hover : theme.background }]}>
      <View style={[styles.glyph, { backgroundColor: on ? theme.accent + '29' : theme.raised }]}><Glyph size={18} color={on ? theme.accent : theme.muted} /></View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={type(15, theme.text, '700')}>{item.title}</Text>
        <Text style={type(13, theme.muted)}>{item.detail}</Text>
      </View>
    </Pressable>;
  };

  return <View style={{ gap: 12 }}>
    <Text accessibilityRole="header" style={type(18, theme.text, '700')}>who can listen</Text>
    <View style={[styles.card, { borderColor: theme.hairline, backgroundColor: theme.surface }]}>
      <View {...radio.group} style={styles.tiles}>{(album ? ALBUM_AUDIENCES : AUDIENCES).map(tile)}</View>
      <Text style={type(14, locked ? theme.muted : theme.text)}>{locked ?? AUDIENCES.find(item => item.value === audience)!.say}</Text>
      {audience === 'supporters' && <>
        <View accessibilityLabel="who can play it" style={{ gap: 8 }}>
          {CHOICES.map(item => {
            const on = chosen(access, item.value);
            return <View key={item.value} style={[styles.choice, { borderColor: on ? theme.accent : theme.line, backgroundColor: on ? theme.accent + '0d' : theme.background }]}>
              <Tick on={on} label={item.title} detail={item.value === 'bought' && boughtWhere.length ? boughtWhere.join(', ') : item.detail}
                disabled={disabled || lastChoice(access, item.value)} onChange={next => choose(item.value, next)} />
              {on && item.value === 'bought' && <View accessibilityLabel="bought where?" style={[styles.nested, { borderTopColor: theme.line }]}>
                <Text style={type(13, theme.muted)}><Text style={type(13, theme.text, '700')}>bought where? </Text>people who buy it in any of these can play it here.</Text>
                {productsFor(products, title, ticked, shared).map(product => <Tick key={product.issuer + product.good} on={ticked(product)}
                  label={`${providerName(product.provider)} · ${product.title}`}
                  detail={productNote(product) || undefined}
                  aside={product.forSale && product.price ? productLine(product, formatPrice) : undefined}
                  disabled={disabled} onChange={next => onChange(setReceipt(access, product, next))} />)}
                {instead && <Text style={type(13, theme.muted)}>{singleInsteadLine(instead, formatPrice)} <Text accessibilityRole="button" disabled={disabled} onPress={pickSingle} style={{ color: theme.accent, textDecorationLine: 'underline' }}>pick it</Text></Text>}
                {!!alone && <Text style={type(13, theme.muted)}>{alone}</Text>}
                <Tick on={!!purchase} label="plyr.fm checkout" detail={purchase ? undefined : 'you set the price'} aside="coming soon" disabled={disabled} onChange={checkout}>
                  {purchase && <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    <Text style={type(15, theme.muted)}>$</Text>
                    <TextInput ref={node => { fields.current.purchase = node; }} accessibilityLabel="price, in US dollars" value={purchase.price} placeholder="5"
                      placeholderTextColor={theme.faint} keyboardType="decimal-pad" editable={!disabled} onChangeText={price => update({ kind: 'purchase', price })}
                      style={[input(!!priceProblem), { width: 84 }]} />
                    <Text style={type(12, theme.faint, '700')}>USD</Text>
                  </View>}
                  {priceProblem && <FieldError>{priceProblem}</FieldError>}
                </Tick>
                {stores.open.length && !stores.stores.length
                  ? <Text style={type(13, theme.muted)}>sell on {stores.open.map(store => providerName(store.id)).join(' or ')}? <InlineLink href="/get-paid">connect your store</InlineLink> to pick what you sell there.</Text>
                  : products.length ? <Text style={type(13, theme.muted)}>prices and for-sale come from each store. change them there.</Text> : null}
                {boughtProblem && <FieldError>{boughtProblem}</FieldError>}
              </View>}
              {on && item.value === 'members' && members && <View style={[styles.nested, { borderTopColor: theme.line }]}>
                <TextInput ref={node => { fields.current.members = node; }} accessibilityLabel="people you name" value={members.people}
                  placeholder="handles, like name.bsky.social" placeholderTextColor={theme.faint} autoCapitalize="none" autoCorrect={false} editable={!disabled}
                  onChangeText={people => update({ kind: 'members', people })} style={input(!!membersProblem)} />
                {membersProblem && <FieldError>{membersProblem}</FieldError>}
              </View>}
            </View>;
          })}
        </View>
      </>}
      {warning && <View accessibilityRole="alert" style={[styles.warning, { borderColor: theme.danger + '55', backgroundColor: theme.danger + '14' }]}><Text style={type(14, theme.text)}>{warning}</Text></View>}
      {!onlyYou(access) && <View style={[styles.more, { borderTopColor: theme.line }]}>
        {!selling ? null : options.sell ? <View style={[styles.way, { borderColor: theme.line, backgroundColor: theme.background }]}>
          <View style={[styles.glyph, { backgroundColor: theme.accent + '29' }]}><ArrowSquareOut size={18} color={theme.accent} /></View>
          <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
            <Text style={type(15, theme.text, '700')}>where else you sell it</Text>
            <TextInput ref={node => { fields.current.sell = node; }} accessibilityLabel="where else you sell it, a link" value={options.sell.url} placeholder="https://you.bandcamp.com/track/…"
              placeholderTextColor={theme.faint} keyboardType="url" autoCapitalize="none" autoCorrect={false} editable={!disabled}
              onChangeText={url => onOptions({ ...options, sell: { ...options.sell!, url } })} style={input(!!sellIssue)} />
            <Text style={type(13, theme.muted)}>listeners get a buy button. a sale there doesn’t open it here.</Text>
            {sellIssue && <FieldError>{sellIssue}</FieldError>}
            {needsSettings && <><FieldError>sign in again to save buy links.</FieldError><Action label="Sign in again" href={{ pathname: '/login', params: { return_to: returnTo } }} /></>}
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="remove where else you sell it" disabled={disabled} hitSlop={6} onPress={() => onOptions({ ...options, sell: undefined })}
            style={({ pressed }) => [styles.remove, { backgroundColor: pressed ? theme.hover : 'transparent' }]}>
            <X size={18} color={theme.muted} />
          </Pressable>
        </View> : <View style={styles.adds}>
          <Pressable accessibilityRole="button" accessibilityLabel="add where else you sell it" disabled={disabled}
            onPress={() => { onOptions({ ...options, sell: { url: '' } }); setTimeout(() => fields.current.sell?.focus(), 0); }}
            style={({ pressed }) => [styles.add, { borderColor: theme.border, backgroundColor: pressed ? theme.hover : 'transparent' }]}>
            <Plus size={15} color={theme.text} /><Text style={type(14, theme.text, '600')}>where else you sell it</Text>
          </Pressable>
        </View>}
        <SwitchRow label="show in feeds" detail={options.listed ? 'in home, latest and top tracks.' : 'off: still on your profile and in search.'} value={options.listed}
          onChange={listed => onOptions({ ...options, listed })} disabled={disabled} />
        <View {...downloadRadio.group} style={{ gap: 8 }}>
          <Text style={type(12, theme.faint, '700')}>DOWNLOADS</Text>
          {downloadChoices(access).map(choice => {
            const on = downloads === choice.value;
            return <Pressable key={choice.value} {...downloadRadio.option(choice.value)}
              style={({ pressed }) => [styles.pick, { borderColor: on ? theme.accent : theme.line, backgroundColor: on ? theme.accent + '14' : pressed ? theme.hover : theme.background, opacity: plyrStorage && !on ? 0.6 : 1 }]}>
              <View style={[styles.dot, { borderColor: on ? theme.accent : theme.border }]}>{on && <View style={[styles.dotFill, { backgroundColor: theme.accent }]} />}</View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={type(15, theme.text, '700')}>{choice.title}</Text>
                <Text style={type(13, theme.muted)}>{choice.detail}</Text>
              </View>
            </Pressable>;
          })}
          {plyrStorage ? <Text style={type(13, theme.muted)}>plyr.fm storage serves the file openly, so downloads stay on.</Text>
            : access.closed ? <Text style={type(13, theme.muted)}>a closed track’s file stays in its space, so only supporters can download it, or no one.</Text> : null}
        </View>
      </View>}
      {needsSignIn && <View style={{ gap: 8 }}>
        <FieldError>sign in again to allow this. what you typed stays here.</FieldError>
        <Action label="Sign in again" href={{ pathname: '/login', params: { return_to: returnTo } }} />
      </View>}
    </View>
    {audience === 'supporters' && <View style={{ gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}><Info size={15} color={theme.faint} /><Text style={type(13, theme.faint, '600')}>what a listener without access sees</Text></View>
      <View style={[styles.card, { borderColor: theme.hairline, backgroundColor: theme.surface }]}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <View style={[styles.art, { backgroundColor: theme.raised }]}>{cover ? <Image source={{ uri: cover }} style={{ width: '100%', height: '100%' }} /> : <MusicNote size={20} color={theme.faint} />}</View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={type(15, theme.text, '700')}>{title.trim() || (album ? 'your album' : 'your track')}</Text>
            <Text numberOfLines={1} style={type(13, theme.muted)}>{artist}</Text>
          </View>
        </View>
        <WaysInList artist={artist} ways={preview.ways} empty preview />
      </View>
    </View>}
  </View>;
}

/** one tick in "people you choose", with what it opens under it */
function Tick({ on, label, detail, aside, disabled, onChange, children }: {
  on: boolean; label: string; detail?: string; aside?: string; disabled?: boolean; onChange: (on: boolean) => void; children?: ReactNode;
}) {
  const theme = useAppearance();
  const type = (size: number, color: string, weight: '400' | '600' | '700' = '400') => ({ color, fontFamily: theme.fontFamily, fontSize: size * theme.scale, fontWeight: weight, lineHeight: size * 1.4 * theme.scale });
  return <View style={styles.tick}>
    <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: on, disabled }} aria-checked={on} accessibilityLabel={[label, detail, aside].filter(Boolean).join(', ')}
      disabled={disabled} onPress={() => onChange(!on)} style={({ pressed }) => [styles.tickRow, { opacity: pressed ? 0.7 : 1 }]}>
      <View style={[styles.box, { borderColor: on ? theme.accent : theme.border, backgroundColor: on ? theme.accent : 'transparent', opacity: disabled && !on ? 0.5 : 1 }]}>
        {on && <Check size={15} color={theme.onAccent} strokeWidth={3} />}
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={type(15, theme.text, '700')}>{label}</Text>
        {detail && <Text style={type(13, theme.muted)}>{detail}</Text>}
      </View>
      {aside && <Text style={type(aside === 'coming soon' ? 12 : 15, aside === 'coming soon' ? theme.muted : theme.text, '700')}>{aside}</Text>}
    </Pressable>
    {children && <View style={{ gap: 6, paddingLeft: 34 }}>{children}</View>}
  </View>;
}

const styles = StyleSheet.create({
  choice: { borderRadius: 12, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 4 },
  nested: { gap: 8, paddingTop: 10, paddingBottom: 10, borderTopWidth: 1 },
  tick: { gap: 4 },
  tickRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52 },
  box: { width: 22, height: 22, borderRadius: 6, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  card: { gap: 12, padding: 16, borderRadius: 12, borderWidth: 1 },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  tile: { flexGrow: 1, flexBasis: 260, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 64, padding: 12, borderRadius: 12, borderWidth: 1.5 },
  glyph: { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  way: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, padding: 12, borderRadius: 12, borderWidth: 1 },
  input: { minHeight: 44, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1 },
  remove: { width: 44, height: 44, marginTop: -6, marginRight: -6, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  adds: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  add: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 14, borderRadius: 22, borderWidth: 1, borderStyle: 'dashed' },
  art: { width: 44, height: 44, borderRadius: 8, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  warning: { padding: 12, borderRadius: 12, borderWidth: 1 },
  more: { gap: 14, paddingTop: 14, borderTopWidth: 1 },
  pick: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, padding: 12, borderRadius: 12, borderWidth: 1.5 },
  dot: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  dotFill: { width: 10, height: 10, borderRadius: 5 },
});
