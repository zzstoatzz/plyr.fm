import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { deleteIconPack, iconLabel, iconPackUri, loadIconPack, missingPair, packPictures, PLYR_DID, type IconPack } from '@plyr/next-core/icon-packs';
import { ICON_GROUPS } from '@plyr/next-core/icons';
import { sayFailure } from '@plyr/next-core/plain-error';
import { useFaces } from '../account/faces';
import { useAppearance } from '../appearance';
import { useAuth } from '../auth';
import { Heading, Status } from '../CatalogPieces';
import { Action, Copy, Page, row } from '../controls';
import { Flag, ShareNetwork, Trash } from '../icons';
import { ReportForm, reportTitle } from '../moderation/ReportForm';
import { PlayerControl } from '../PlayerControl';
import { shareLink } from '../ShareLink';
import { Sheet } from '../Sheet';
import { Text } from '../Text';
import { toast } from '../toast';
import { Drawing } from './Drawing';
import { IconColors } from './IconColors';
import { useWearing } from './use-wearing';

/** one icon pack: every drawing in it, who made them, and wearing or changing it */
export function PackPage() {
  const { did, rkey } = useLocalSearchParams<{ did: string; rkey: string }>();
  const uri = iconPackUri(did, rkey);
  const [pack, setPack] = useState<IconPack | null>();
  const [error, setError] = useState('');
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    const leaving = new AbortController();
    setError('');
    loadIconPack(uri, leaving.signal).then(setPack, failure => { if (!leaving.signal.aborted) setError(sayFailure(failure, "couldn't load that icon pack.")); });
    return () => leaving.abort();
  }, [uri, turn]);
  if (pack) return <Pack pack={pack} />;
  return <Page title="icon pack">
    {pack === null ? <><Copy>that icon pack is gone.</Copy><Action label="pick another" href="/icon-packs" /></> : <Status loading={!error} error={error} retry={() => setTurn(turn + 1)} />}
  </Page>;
}

function Pack({ pack }: { pack: IconPack }) {
  const theme = useAppearance();
  const router = useRouter();
  const auth = useAuth();
  const { on, wearPack, wearOurs } = useWearing();
  const [sheet, setSheet] = useState<'delete' | 'report'>();
  const [deleting, setDeleting] = useState(false);
  const [failed, setFailed] = useState('');
  const icons = useMemo(() => packPictures(pack), [pack]);
  const makers = [...new Set([pack.did, ...Object.values(icons).map(icon => icon.did)])];
  const faces = useFaces(makers.filter(maker => maker !== PLYR_DID));
  const [by, ...others] = makers.map(maker => maker === PLYR_DID ? 'plyr.fm' : faces[maker]?.name);
  const credit = [by && `by ${by}`, others.some(Boolean) && `with drawings by ${others.filter(Boolean).join(', ')}`].filter(Boolean).join(', ');
  const wearing = on === pack.uri;

  async function remove() {
    if (!auth.rpc || deleting) return;
    setDeleting(true);
    setFailed('');
    try {
      await deleteIconPack(auth.rpc, pack);
      if (wearing) wearOurs();
      toast.success(`deleted ${pack.name}`);
      setSheet(undefined);
      router.dismissTo('/icon-packs');
    } catch (failure) { setFailed(sayFailure(failure, "couldn't delete that. try again.")); }
    finally { setDeleting(false); }
  }

  return <Page title={pack.name}>
    {credit ? <Copy>{credit}</Copy> : null}
    <View style={row}>
      <Action primary={!wearing} selected={wearing} label={wearing ? 'wearing' : 'wear it'} onPress={() => wearing ? wearOurs() : wearPack(pack.uri)} />
      <Action label="change icons" onPress={() => { wearPack(pack.uri); router.push('/icon-packs/edit'); }} />
      <PlayerControl icon={ShareNetwork} label={`share ${pack.name}`} onPress={() => void shareLink(`/icon-packs/${pack.did}/${pack.rkey}`)} />
      {auth.did === pack.did ? <PlayerControl icon={Trash} label={`delete ${pack.name}`} onPress={() => { setFailed(''); setSheet('delete'); }} />
        : auth.did ? <PlayerControl icon={Flag} label={`report ${pack.name}`} onPress={() => setSheet('report')} /> : null}
    </View>
    <IconColors />
    {ICON_GROUPS.map(group => {
      const drawn = group.icons.filter(slot => icons[slot]);
      return drawn.length ? <View key={group.name}>
        <Heading>{group.name}</Heading>
        <View style={styles.icons}>{drawn.map(slot => {
          const other = missingPair(slot, item => !!icons[item]);
          return <View key={slot} style={styles.icon} accessible accessibilityLabel={iconLabel(slot)}>
            <Drawing picture={icons[slot]!} slot={slot} size={38} />
            <Text numberOfLines={1} style={{ color: theme.text, fontSize: 13 * theme.scale }}>{iconLabel(slot)}</Text>
            {other ? <Text style={{ color: theme.muted, fontSize: 12 * theme.scale, textAlign: 'center' }}>needs {iconLabel(other)} too</Text> : null}
          </View>;
        })}</View>
      </View> : null;
    })}
    {sheet === 'delete' ? <Sheet title={`delete ${pack.name}?`} close={() => { if (!deleting) setSheet(undefined); }}>
      <Copy>anyone using it goes back to plyr.fm's icons. the drawings stay in doodl.</Copy>
      {failed ? <Copy live>{failed}</Copy> : null}
      <Action primary destructive label={deleting ? 'deleting…' : 'delete'} disabled={deleting} onPress={() => void remove()} />
    </Sheet> : null}
    {sheet === 'report' ? <Sheet title={reportTitle('pack', pack.name)} close={() => setSheet(undefined)}>
      <ReportForm subject={pack.uri} kind="pack" name={pack.name} owner={by} done={() => setSheet(undefined)} />
    </Sheet> : null}
  </Page>;
}

const styles = StyleSheet.create({
  icons: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 18, paddingTop: 16 },
  icon: { width: '25%', alignItems: 'center', gap: 10, paddingHorizontal: 4 },
});
