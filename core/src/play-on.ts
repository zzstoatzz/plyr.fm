import { deviceName } from './device-label.ts';
import type { PersonalDevice } from './jam-connection.ts';

export interface PlayOnRow extends PersonalDevice {
  here: boolean;
  /** This device makes the sound now. */
  holds: boolean;
  playing: boolean;
  /** Unique among the rows, so two tabs of one browser read apart: "Mac · Chrome", "Mac · Chrome 2". */
  name: string;
}

/** The rows of the "play on" list, the same on web and iOS. `self` names this device ("this browser", "this iPhone"). */
export function playOnRows(devices: PersonalDevice[], at: { clientId: string; holder?: string; playing: boolean; self: string }): PlayOnRow[] {
  const seen = new Map<string, number>();
  return devices.map(device => {
    const here = device.clientId === at.clientId;
    const holds = device.clientId === at.holder;
    const base = here ? at.self : deviceName(device.label);
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { ...device, here, holds, playing: holds && at.playing, name: count > 1 ? `${base} ${count}` : base };
  });
}
