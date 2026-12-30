import { useState } from 'react';
import type { Href } from 'expo-router';
import { useAuth } from '../auth';
import { usePlayback } from '../playback';
import { Sheet } from '../Sheet';
import { JamPanel } from './JamPanel';

export function JamSheet({ close, returnTo, navigate }: { close(): void; returnTo: string; navigate(target: Href): void }) {
  const { jam } = usePlayback();
  const { did } = useAuth();
  const [starting, setStarting] = useState('');
  return <Sheet title={!jam ? starting ? 'your jam' : 'start a jam' : jam.host === did ? 'your jam' : 'you’re in a jam'} close={close}>
    <JamPanel starting={starting} setStarting={setStarting} returnTo={returnTo} left={close} navigate={target => { close(); navigate(target); }} />
  </Sheet>;
}
