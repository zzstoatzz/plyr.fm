import { useLocalSearchParams } from 'expo-router';
import { TrackEditor } from '../../../../src/publishing/TrackEditor';

export default function EditTrack() {
  const { id, section } = useLocalSearchParams<{ id: string; section?: string }>();
  return <TrackEditor id={id} section={section} />;
}
