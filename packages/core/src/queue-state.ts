export interface QueueTrack { id: string }
/** What a picked track was queued with: an album or a list, by the name people saw. The id tells two queued copies apart. */
export interface QueueSource { id: string; label: string }
/** A pick queued by itself says no source, and neither does the tail: its own label names it. */
export interface QueueEntry<T> { key: string; track: T; from?: QueueSource }
export interface QueueTail { from: number; kind: 'collection' | 'generated'; label: string }
export interface QueueState<T> { entries: QueueEntry<T>[]; index: number; tail?: QueueTail }
export const MAX_QUEUE_TRACKS = 200;

export function emptyQueue<T>(): QueueState<T> { return { entries: [], index: -1 }; }

/** Enough of a queue to tell where its parts end. */
type QueueShape = { entries: readonly unknown[]; index: number; tail?: QueueTail };

/** The most a name can take in the account's queue, in bytes. */
const MAX_LABEL_BYTES = 200;
export function queueLabel(name: string): string {
  const letters = [...name.trim()];
  const size = (text: string) => new TextEncoder().encode(text).length;
  if (size(letters.join('')) <= MAX_LABEL_BYTES) return letters.join('');
  while (letters.length && size(letters.join('') + '…') > MAX_LABEL_BYTES) letters.pop();
  return letters.join('') + '…';
}

export function isQueueSource(value: unknown): value is QueueSource {
  return !!value && typeof value === 'object' && 'id' in value && typeof value.id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value.id)
    && 'label' in value && typeof value.label === 'string' && value.label.length > 0 && value.label.length <= MAX_LABEL_BYTES;
}

const sameSource = (a: { from?: QueueSource } | undefined, b: { from?: QueueSource } | undefined) => !!a && !!b && a.from?.id === b.from?.id;

/** Tracks side by side that arrived together, from `at` up to `end`. No `label` means the listener queued them one by one. */
export interface QueueChunk { at: number; end: number; label?: string; tail?: QueueTail['kind'] }

/** What is still to come, in the pieces it arrived in and the order they play. */
export function queueChunks(state: Pick<QueueState<unknown>, 'entries' | 'index' | 'tail'>): QueueChunk[] {
  const { entries, tail } = state, picks = explicitEnd(state), chunks: QueueChunk[] = [];
  for (let at = state.index + 1; at < picks; at++) {
    const last = chunks.at(-1), { from } = entries[at];
    if (last && sameSource(entries[at - 1], entries[at])) last.end = at + 1;
    else chunks.push({ at, end: at + 1, ...(from ? { label: from.label } : {}) });
  }
  if (tail && picks < entries.length) chunks.push({ at: picks, end: entries.length, label: tail.label, tail: tail.kind });
  return chunks;
}

export function explicitEnd(state: QueueShape): number {
  return Math.max(state.index + 1, state.tail?.from ?? state.entries.length);
}

export function switchContext<T extends QueueTrack>(state: QueueState<T>, entries: QueueEntry<T>[], at: number, label?: string): QueueState<T> {
  const current = entries[at];
  if (!current) return state;
  const picks = state.entries.slice(state.index + 1, explicitEnd(state));
  const ahead = new Set(picks.map(entry => entry.track.id));
  const tail = label ? entries.slice(at + 1).filter(entry => !ahead.has(entry.track.id)) : [];
  return { entries: [current, ...picks, ...tail].slice(0, MAX_QUEUE_TRACKS), index: 0,
    ...(label && tail.length ? { tail: { from: 1 + picks.length, kind: 'collection', label } } : {}) };
}

export function compactHistory<T>(state: QueueState<T>, wanted: number): QueueState<T> {
  const drop = Math.min(Math.max(0, state.index), Math.max(0, state.entries.length + wanted - MAX_QUEUE_TRACKS));
  return drop ? { ...state, entries: state.entries.slice(drop), index: state.index - drop,
    ...(state.tail ? { tail: { ...state.tail, from: Math.max(0, state.tail.from - drop) } } : {}) } : state;
}

export function enqueue<T>(state: QueueState<T>, entry: QueueEntry<T>): QueueState<T> {
  if (state.entries.some(previous => previous.key === entry.key)) return state;
  state = compactHistory(state, 1);
  if (state.entries.length >= MAX_QUEUE_TRACKS) return state;
  const at = explicitEnd(state);
  return { ...state, entries: [...state.entries.slice(0, at), entry, ...state.entries.slice(at)],
    index: state.index < 0 ? 0 : state.index, ...(state.tail ? { tail: { ...state.tail, from: at + 1 } } : {}) };
}

export function appendContinuation<T extends QueueTrack>(state: QueueState<T>, entries: QueueEntry<T>[]): QueueState<T> {
  if (state.tail?.kind === 'collection' && state.index + 1 < state.entries.length) return state;
  const seen = new Set(state.entries.map(entry => entry.track.id));
  const fresh = entries.filter(entry => { if (seen.has(entry.track.id)) return false; seen.add(entry.track.id); return true; });
  if (!fresh.length) return state;
  state = compactHistory(state, fresh.length);
  return { ...state, entries: [...state.entries, ...fresh].slice(0, MAX_QUEUE_TRACKS), tail: { from: explicitEnd(state), kind: 'generated', label: 'keep playing' } };
}

export function trimGenerated<T>(state: QueueState<T>): QueueState<T> {
  if (state.tail?.kind !== 'generated') return state;
  return { entries: state.entries.slice(0, explicitEnd(state)), index: state.index };
}

export function clearPicks<T>(state: QueueState<T>): QueueState<T> {
  const from = state.index + 1;
  const tail = state.entries.slice(explicitEnd(state));
  return { ...state, entries: [...state.entries.slice(0, from), ...tail], ...(state.tail ? { tail: { ...state.tail, from } } : {}) };
}

/** Takes out these entries, whichever of them are still to come. */
export function removeEntries<T>(state: QueueState<T>, keys: ReadonlySet<string>): QueueState<T> {
  const boundary = explicitEnd(state);
  const gone = (entry: QueueEntry<T>, at: number) => at > state.index && keys.has(entry.key);
  const entries = state.entries.filter((entry, at) => !gone(entry, at));
  if (entries.length === state.entries.length) return state;
  const { tail, ...rest } = state;
  const from = boundary - state.entries.slice(0, boundary).filter(gone).length;
  return { ...rest, entries, ...(tail && from < entries.length ? { tail: { ...tail, from } } : {}) };
}

/** Where entries taken out of the queue go back to: before the entry they stood in front of, or as the list that was playing. */
export interface QueuePlace { from?: QueueSource; beforeKey?: string | null; tail?: boolean }

export function restoreEntries<T>(state: QueueState<T>, wanted: QueueEntry<T>[], place: QueuePlace): QueueState<T> {
  const known = new Set(state.entries.map(entry => entry.key));
  const missing = wanted.filter(entry => !known.has(entry.key));
  if (!missing.length) return state;
  state = compactHistory(state, missing.length);
  const boundary = explicitEnd(state);
  // the list goes back where it was unless another one has started since: then it waits with the picks
  const asTail = !!place.tail && !!place.from && !(state.tail?.kind === 'collection' && boundary < state.entries.length);
  const kept = asTail ? state.entries.slice(0, boundary) : state.entries; // suggestions only filled in for the list
  const before = asTail || !place.beforeKey ? -1 : state.entries.findIndex(entry => entry.key === place.beforeKey);
  const at = before < 0 ? boundary : Math.min(Math.max(before, state.index + 1), boundary);
  const back = missing.slice(0, MAX_QUEUE_TRACKS - kept.length).map(({ key, track }): QueueEntry<T> => ({ key, track, ...(place.from && !asTail ? { from: place.from } : {}) }));
  if (!back.length) return state;
  const { tail, ...rest } = state;
  return { ...rest, index: state.index < 0 ? 0 : state.index, entries: [...kept.slice(0, at), ...back, ...kept.slice(at)],
    ...(asTail ? { tail: { from: boundary, kind: 'collection' as const, label: place.from!.label } } : tail ? { tail: { ...tail, from: boundary + back.length } } : {}) };
}

export function removeEntry<T>(state: QueueState<T>, at: number): QueueState<T> {
  if (at <= state.index || at >= state.entries.length || !Number.isInteger(at)) return state;
  return { ...state, entries: state.entries.filter((_, index) => index !== at),
    ...(state.tail ? { tail: { ...state.tail, from: state.tail.from - Number(at < state.tail.from) } } : {}) };
}

export function moveEntry<T>(state: QueueState<T>, from: number, to: number): QueueState<T> {
  if (![from, to].every(at => Number.isInteger(at) && at > state.index && at < state.entries.length) || from === to) return state;
  const boundary = explicitEnd(state);
  if (from < boundary) to = Math.min(to, boundary - 1);
  if (from === to) return state;
  const entries = state.entries.slice();
  const [entry] = entries.splice(from, 1);
  // away from what it was queued with, a track is a pick of its own
  const near = to > state.index + 1 && sameSource(entries[to - 1], entry) || sameSource(entries[to], entry);
  entries.splice(to, 0, near || !entry.from ? entry : { key: entry.key, track: entry.track });
  return { ...state, entries, ...(state.tail ? { tail: { ...state.tail, from: boundary + Number(from >= boundary && to <= boundary) } } : {}) };
}

/** Where the tracks the listener chose end: their picks, and the rest of the album or playlist they started. Suggestions come after. */
export function chosenEnd(state: QueueShape): number {
  return state.tail?.kind === 'collection' ? state.entries.length : explicitEnd(state);
}

/** Whether anything the listener chose has an order to change. */
export function canShuffle(state: QueueShape): boolean {
  return queueChunks(state as QueueState<unknown>).some(chunk => chunk.tail !== 'generated' && chunk.end - chunk.at > 1);
}

/** What arrived together stays together, in the same place: each chunk is shuffled among itself, and suggestions never are. */
export function shuffleChosen<T>(state: QueueState<T>, random: () => number = Math.random): QueueState<T> {
  const entries = state.entries.slice();
  for (const { at: from, end, tail } of queueChunks(state)) {
    if (tail === 'generated') continue;
    for (let at = end - 1; at > from; at--) {
      const to = from + Math.floor(random() * (at - from + 1));
      [entries[at], entries[to]] = [entries[to], entries[at]];
    }
  }
  return { ...state, entries };
}

/** A shuffled copy, never starting on `avoid` when anything else could go first. */
export function shuffled<T>(values: readonly T[], avoid?: (value: T) => boolean, random: () => number = Math.random): T[] {
  const copy = [...values];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  if (avoid && copy.length > 1 && avoid(copy[0])) copy.push(copy.shift() as T);
  return copy;
}
