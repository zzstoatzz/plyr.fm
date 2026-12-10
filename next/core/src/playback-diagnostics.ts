/**
 * A short on-device record of recent playback attempts, so a failure on a phone
 * can be read without a cable: settings shares it as text. A failed play of a
 * public track sends its tail (`playbackTrail`) with the failure report; the
 * events hold hosts, never full URLs, and private tracks are only "private".
 */
export type DiagnosticFields = Record<string, string | number | boolean | null | undefined>;
export interface DiagnosticEvent { at: number; event: string; fields: DiagnosticFields }

const LIMIT = 80;
const events: DiagnosticEvent[] = [];

export function recordPlayback(event: string, fields: DiagnosticFields = {}, at = Date.now()) {
  events.push({ at, event, fields });
  if (events.length > LIMIT) events.splice(0, events.length - LIMIT);
}

export function playbackEvents(): readonly DiagnosticEvent[] {
  return events;
}

export function clearPlaybackEvents() {
  events.length = 0;
}

/** The host of a URL, or `null` for anything that isn't one; full URLs can carry signatures. */
export function urlHost(url: string | undefined | null): string | null {
  if (!url) return null;
  try { return new URL(url).host; } catch { return null; }
}

export function formatPlaybackEvents(list: readonly DiagnosticEvent[], header: DiagnosticFields = {}): string {
  const line = (fields: DiagnosticFields) => Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${value}`).join(' ');
  const head = line(header);
  return [head, ...list.map(item => `${new Date(item.at).toISOString()} ${item.event}${Object.keys(item.fields).length ? ' ' + line(item.fields) : ''}`)]
    .filter(Boolean).join('\n');
}

/**
 * The last events before `now` as one line, newest last, each stamped with seconds before `now`,
 * cut from the oldest end to fit `maxLength`. It rides along with a failure report so the report
 * says how playback got there, not only where it stopped.
 */
export function playbackTrail(list: readonly DiagnosticEvent[], now = Date.now(), maxLength = 1500): string {
  const line = (item: DiagnosticEvent) => {
    const fields = Object.entries(item.fields).filter(([, value]) => value !== undefined).map(([key, value]) => `${key}=${value}`).join(' ');
    return `-${((now - item.at) / 1000).toFixed(1)}s ${item.event}${fields ? ' ' + fields : ''}`;
  };
  const kept: string[] = [];
  let length = 0;
  for (let index = list.length - 1; index >= 0; index--) {
    const next = line(list[index]);
    if (length + next.length + 3 > maxLength) break;
    kept.unshift(next);
    length += next.length + 3;
  }
  return kept.join(' | ');
}
