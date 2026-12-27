/**
 * A short on-device record of recent playback attempts, so a failure on a phone
 * can be read without a cable: settings shares it as text. A failed play of a
 * track sends its tail (`playbackTrail`) with the failure report; the events hold
 * hosts, never full URLs, and an only-you track's tail holds neither (`unnamed`).
 */
export type DiagnosticFields = Record<string, string | number | boolean | null | undefined>;
export interface DiagnosticEvent { at: number; event: string; fields: DiagnosticFields }

const LIMIT = 80;
const events: DiagnosticEvent[] = [];
let watcher: ((event: DiagnosticEvent) => void) | undefined;

export function recordPlayback(event: string, fields: DiagnosticFields = {}, at = Date.now()) {
  events.push({ at, event, fields });
  if (events.length > LIMIT) events.splice(0, events.length - LIMIT);
  // a watcher that breaks must not take the song with it
  try { watcher?.({ at, event, fields }); } catch (error) { console.warn('[speed log]', error); }
}

/** An event only the speed log wants: nothing is kept while nobody watches. */
export function tracePlayback(event: string, fields?: DiagnosticFields) {
  if (watcher) recordPlayback(event, fields);
}

export function watchPlayback(watch: (event: DiagnosticEvent) => void) {
  watcher = watch;
  return () => { if (watcher === watch) watcher = undefined; };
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

/** Text without any address or account in it: an only-you track's record, file and server stay out of a failure report. */
export function withoutAddresses(text: string): string {
  return text.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '(address)').replace(/\bdid:[a-z0-9]+:[\w.:%|-]+/gi, '(account)');
}

/** The events an only-you track's report may carry: no host, and no first bytes, which can hold its title. */
export function unnamed(list: readonly DiagnosticEvent[]): DiagnosticEvent[] {
  return list.map(({ at, event, fields: { host, head, ...fields } }) => ({ at, event,
    fields: Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, typeof value === 'string' ? withoutAddresses(value) : value])) }));
}
