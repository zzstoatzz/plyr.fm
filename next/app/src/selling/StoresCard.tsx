import { sayFailure } from '@plyr/next-core/plain-error';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { formatPrice } from '@plyr/next-core/access/policy';
import { openProviders, type ReceiptProvider, type StoreProduct } from '@plyr/next-core/access/providers';
import { productLine, productNote, publicRecords, shopHandle, withoutStore, withStore, type Store } from '@plyr/next-core/access/stores';
import type { SellingSettings } from '@plyr/next-core/selling';
import { memberDid } from '../access/policy-pds';
import { api } from '../api-client';
import { useAppearance } from '../appearance';
import { Action, Copy, Field, row } from '../controls';
import { Sheet } from '../Sheet';
import { Text } from '../Text';

/** stores the artist sells through, connected once so their products can be picked under "people who bought it". only stores that count for this artist show. */
export function StoresCard({ did, handle, settings, busy, save }: {
  did: string; handle?: string; settings: SellingSettings; busy: boolean;
  save: (patch: Partial<SellingSettings>, done: string) => Promise<boolean>;
}) {
  const theme = useAppearance();
  const [open, setOpen] = useState<ReceiptProvider[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [connecting, setConnecting] = useState<ReceiptProvider>();
  const connected = (provider: string) => settings.stores.find(store => store.provider === provider);
  const small = { color: theme.faint, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale, lineHeight: 18 * theme.scale };

  useEffect(() => {
    const controller = new AbortController();
    api.artist(did, controller.signal).then(artist => setOpen(openProviders(artist.store_providers)), () => {});
    return () => controller.abort();
  }, [did]);
  useEffect(() => {
    for (const store of settings.stores) {
      if (names[store.shop]) continue;
      void shopHandle(store.shop).then(name => setNames(current => ({ ...current, [store.shop]: name })));
    }
  }, [settings.stores, names]);

  if (!open.length) return null;
  return <View style={{ gap: 4 }}>
    <Text style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, fontWeight: '700' }}>stores</Text>
    <Text style={small}>connect a store you sell through. people who buy there can play it here.</Text>
    {open.map(provider => {
      const store = connected(provider.id);
      return <View key={provider.id} style={[styles.line, { borderTopColor: theme.hairline }]}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, fontWeight: '600' }}>{provider.name}</Text>
          <Text numberOfLines={1} style={small}>{store ? `connected: ${names[store.shop] ?? 'your shop'}` : 'not connected'}</Text>
        </View>
        {store ? <>
          <Action label="change" disabled={busy} onPress={() => setConnecting(provider)} />
          <Action label="disconnect" disabled={busy} onPress={() => void save({ stores: withoutStore(settings.stores, provider.id) }, `${provider.name} disconnected. tracks it opens stay as they are.`)} />
        </> : <Action label="connect" disabled={busy} onPress={() => setConnecting(provider)} />}
      </View>;
    })}
    {!!settings.stores.length && <Text style={[small, { marginTop: 4 }]}>pick what they bought (an album or the track alone) under "people who bought it" when you choose who can listen.</Text>}
    {connecting && <ConnectSheet provider={connecting} busy={busy} close={() => { if (!busy) setConnecting(undefined); }}
      address={(() => { const current = connected(connecting.id); return current ? names[current.shop] ?? current.shop : handle ?? ''; })()}
      storefront={connected(connecting.id)?.storefront?.replace(/^did:web:/, '') ?? ''}
      connect={async (shop, storefront) => {
        const store: Store = { provider: connecting.id, shop, ...(storefront ? { storefront } : {}) };
        if (await save({ stores: withStore(settings.stores, store) }, `${connecting.name} connected`)) setConnecting(undefined);
      }} />}
  </View>;
}

function ConnectSheet({ provider, address: initial, storefront: initialStorefront, busy, close, connect }: {
  provider: ReceiptProvider; address: string; storefront: string; busy: boolean; close: () => void; connect: (shop: string, storefront?: string) => Promise<void>;
}) {
  const theme = useAppearance();
  const [address, setAddress] = useState(initial);
  const [storefrontAddress, setStorefrontAddress] = useState(initialStorefront);
  const [found, setFound] = useState<{ shop: string; storefront?: string; products: StoreProduct[] }>();
  const ready = !!address.trim() && (!provider.storefront || !!storefrontAddress.trim());
  const [looking, setLooking] = useState(false);
  const [problem, setProblem] = useState('');
  const small = { color: theme.faint, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale, lineHeight: 18 * theme.scale };
  const look = async () => {
    setProblem(''); setFound(undefined); setLooking(true);
    try {
      const storefront = provider.storefront ? provider.storefront.did(storefrontAddress) : undefined;
      if (provider.storefront && !storefront) { setProblem(`that isn't a web address. it looks like ${provider.storefront.placeholder}.`); return; }
      const shop = await memberDid(address);
      const products = await provider.products(shop, publicRecords(), storefront);
      if (!products.length) setProblem(`nothing is for sale on ${provider.name} from ${address.trim().replace(/^@/, '')} yet.`);
      else setFound({ shop, storefront, products });
    } catch (failure) {
      setProblem(sayFailure(failure, 'could not read that shop.'));
    } finally { setLooking(false); }
  };
  return <Sheet title={`connect ${provider.name}`} close={close}>
    <View style={{ gap: 10, paddingTop: 8 }}>
      <Field label="the account your shop sells from" value={address} onChangeText={text => { setAddress(text); setFound(undefined); }} placeholder="you.bsky.social" autoFocus
        autoCapitalize="none" autoCorrect={false} returnKeyType="search" onSubmitEditing={() => { if (ready) void look(); }} />
      {provider.storefront && <Field label={provider.storefront.ask} value={storefrontAddress} onChangeText={text => { setStorefrontAddress(text); setFound(undefined); }} placeholder={provider.storefront.placeholder}
        autoCapitalize="none" autoCorrect={false} keyboardType="url" returnKeyType="search" onSubmitEditing={() => { if (ready) void look(); }} />}
      {problem ? <Text role="alert" accessibilityLiveRegion="polite" style={{ color: theme.danger, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale }}>{problem}</Text> : null}
      {!found && <View style={row}><Action primary label={looking ? 'looking…' : 'find'} disabled={looking || !ready} onPress={() => void look()} /></View>}
      {found && <>
        <Text style={small}>for sale in your shop</Text>
        {found.products.map(product => <View key={product.good} style={[styles.line, { borderTopColor: theme.hairline }]}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, fontWeight: '600' }}>{product.title}</Text>
            {!!productNote(product) && <Text style={small}>{productNote(product)}</Text>}
          </View>
          <Text style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, fontWeight: '800' }}>{productLine(product, formatPrice)}</Text>
        </View>)}
        <Copy>connecting changes nothing for listeners. it makes these choosable under who can listen.</Copy>
        <View style={row}><Action primary label="connect" disabled={busy} onPress={() => void connect(found.shop, found.storefront)} /></View>
      </>}
    </View>
  </Sheet>;
}

const styles = StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 56, paddingVertical: 6, borderTopWidth: StyleSheet.hairlineWidth },
});
