/** Small strings kept on this device. Reads and writes never throw: without storage, nothing is remembered. */
export interface DeviceStore { read(key: string): string | null; write(key: string, value: string): void }

const DAY = 24 * 60 * 60_000;

/** Whether a check that found nothing to do was already made on this device in the last day. */
export function checkedToday(store: DeviceStore, key: string, now = Date.now()): boolean {
  const age = now - Number(store.read(key) ?? NaN);
  return age >= 0 && age < DAY;
}

export function markChecked(store: DeviceStore, key: string, now = Date.now()) {
  store.write(key, String(now));
}
