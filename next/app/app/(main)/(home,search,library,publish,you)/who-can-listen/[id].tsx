import { Redirect, useLocalSearchParams } from 'expo-router';

// who can listen moved into edit track; old links land on that section
export default function WhoCanListen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <Redirect href={{ pathname: '/edit-track/[id]', params: { id, section: 'who-can-listen' } }} />;
}
