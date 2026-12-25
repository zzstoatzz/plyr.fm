import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { isLocalPack, type LocalPack } from '@plyr/next-core/icon-pack-wearing';
import { accountIconPacks, browseIconPacks, packPictures, packSize, PLYR_DID, type IconPack } from '@plyr/next-core/icon-packs';
import { useFaces } from '../account/faces';
import { useAuth } from '../auth';
import { Status, usePages } from '../CatalogPieces';
import { Copy, Page } from '../controls';
import { LoadMore } from '../LoadMore';
import { IconColors } from './IconColors';
import { localPacks } from './local-packs';
import { PackCard } from './PackCard';
import { useWearing } from './use-wearing';
import { useWornPack } from './worn';

const everyone = async (cursor?: string) => {
  const page = await browseIconPacks(cursor);
  return { object: 'list' as const, data: page.packs, has_more: !!page.cursor, next_cursor: page.cursor };
};

/** everyone's icon packs, and the ones only this phone has */
export function IconPacks() {
  const { did } = useAuth();
  const { on, wearPack, wearDraft, wearOurs } = useWearing();
  const pages = usePages<IconPack>(everyone);
  const [drafts, setDrafts] = useState<LocalPack[]>([]);
  // yours and plyr.fm's come straight from the accounts: everyone's list takes a moment to see a new one
  const [firsts, setFirsts] = useState<IconPack[]>([]);
  useFocusEffect(useCallback(() => {
    let live = true;
    void localPacks().then(found => { if (live) setDrafts(found); }, () => undefined);
    void Promise.all([did, PLYR_DID].map(maker => maker ? accountIconPacks(maker).catch(() => []) : [])).then(found => { if (live) setFirsts(found.flat()); });
    return () => { live = false; };
  }, [did]));
  const packs = [...firsts, ...pages.data.filter(pack => !firsts.some(first => first.uri === pack.uri))];
  // the one you're wearing is on this phone, so it's here even when the list can't load it
  const worn = useWornPack();
  const missing = worn && worn.uri === on && !isLocalPack(on) && !packs.some(pack => pack.uri === on) ? worn : undefined;
  const faces = useFaces([...new Set(packs.map(pack => pack.did))].filter(maker => maker !== did && maker !== PLYR_DID));
  const by = (maker: string) => maker === did ? 'you' : maker === PLYR_DID ? 'plyr.fm' : faces[maker]?.name;
  return <Page title="icon packs">
    <Copy>tap one to wear it. only you see it.</Copy>
    <IconColors />
    <PackCard name="plyr.fm's" note="the usual" icons={{}} on={!on} onWear={wearOurs} />
    {drafts.map(draft => <PackCard key={draft.id} name={draft.name || 'my icons'} note="only you can see it" icons={draft.icons} on={on === draft.id} onWear={() => void wearDraft(draft)} />)}
    {missing && <PackCard name={missing.name} note={packSize(missing.from.length)} icons={packPictures({ icons: missing.from })} on onWear={() => wearPack(missing.uri)} />}
    {packs.map(pack => <PackCard key={pack.uri} name={pack.name} note={[by(pack.did), packSize(pack.icons.length)].filter(Boolean).join(' · ')} icons={packPictures(pack)}
      href={{ pathname: '/icon-packs/[did]/[rkey]', params: { did: pack.did, rkey: pack.rkey } }} on={on === pack.uri} onWear={() => wearPack(pack.uri)} />)}
    <Status loading={pages.loading} error={pages.error} retry={pages.more} />
    <LoadMore more={pages.cursor} loading={pages.loading} error={pages.error} load={pages.more} />
  </Page>;
}
