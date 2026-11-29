import { router } from 'expo-router';
import { PencilSimple } from './icons';
import { PlayerControl } from './PlayerControl';

/** the artist's way into edit track from their track page, where every listener-facing detail, who can listen included, is changed */
export function EditTrackButton({ id }: { id: string }) {
  return <PlayerControl icon={PencilSimple} label="Edit track" onPress={() => router.push({ pathname: '/edit-track/[id]', params: { id } })} />;
}
