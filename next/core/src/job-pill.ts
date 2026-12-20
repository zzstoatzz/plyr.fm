/**
 * The ring pill: the one place a person watches background work. Every job of a batch (an album's tracks,
 * new audio for a track, anything long-running) is one arc around a cover; the pill grows once when the
 * batch is up, then leaves. Problems stay until they're looked at. Progress never becomes a toast.
 */
export type PillState = 'waiting' | 'moving' | 'paused' | 'done' | 'problem';
export type PillItem<Cover = unknown> = {
  id: string; title: string; state: PillState;
  /** 0..1 of this item's whole run, when known */
  progress?: number;
  /** what the batch is called when its items share it, e.g. an album's name */
  group?: string;
  /** where it is in a word: a measured percent, or the name of the step it's on */
  word?: string;
  /** one or two words on a problem */
  reason?: string;
  /** the whole sentence, for screen readers and hover */
  detail?: string;
  cover?: Cover;
  /** where the finished thing lives */
  href?: string;
};
export type PillStage = 'going' | 'finished' | 'leaving' | 'problem';
export type PillView<Cover = unknown> = {
  stage: PillStage; title: string; label: string; total: number; done: number; problems: number; paused: boolean;
  /** one per item, in order, each 0..1 filled; `problem` arcs draw amber */
  arcs: { fill: number; problem: boolean }[];
  covers: Cover[]; items: PillItem<Cover>[]; href?: string;
  /** what VoiceOver and screen readers hear */
  announce: string;
};

/** How long the grown "it's up" pill stays, then how long the small play-shaped pill lingers. */
export const PILL_FINISHED_MS = 4500, PILL_LEAVING_MS = 2500;
const settled = (state: PillState) => state === 'done' || state === 'problem';

export function pillView<Cover>(items: readonly PillItem<Cover>[], stage: PillStage): PillView<Cover> | undefined {
  if (!items.length) return;
  const total = items.length, done = items.filter(item => item.state === 'done').length;
  const problems = items.filter(item => item.state === 'problem').length;
  const paused = stage === 'going' && items.some(item => item.state === 'paused') && !items.some(item => item.state === 'moving');
  const groups = new Set(items.map(item => item.group));
  const [only] = groups;
  const title = groups.size === 1 && only ? only : total === 1 ? items[0].title : `${total} tracks`;
  const single = total === 1 ? items[0] : undefined;
  const label = stage === 'problem' ? (single ? single.reason ?? 'failed' : `${done}/${total}`)
    : paused ? 'paused'
    : stage !== 'going' ? 'up'
    : single ? single.word ?? (single.progress === undefined ? single.title : `${Math.floor(single.progress * 100)}%`)
    : `${done}/${total}`;
  const arcs = items.map(item => ({ fill: item.state === 'done' ? 1 : item.state === 'problem' ? 1 : item.state === 'waiting' ? 0 : Math.max(0.04, Math.min(1, item.progress ?? 0)), problem: item.state === 'problem' }));
  const covers = [...new Set(items.flatMap(item => item.cover === undefined ? [] : [item.cover]))].slice(0, 2);
  const firstDone = items.find(item => item.state === 'done' && item.href);
  const announce = stage === 'problem' ? `${title}: ${problems} of ${total} need you`
    : stage === 'going' ? (paused ? `${title} paused` : `${title}: ${done} of ${total} up`) : `${title} is up`;
  return { stage, title, label, total, done, problems, paused, arcs, covers, items: [...items], href: firstDone?.href, announce };
}

/**
 * Remembers a batch across the queue's snapshots (which forget finished jobs) and runs the pill's ending:
 * all up → `finished`, then `leaving`, then gone; any problem → `problem` until `dismiss`.
 */
export function pillStore<Cover>(timers: { set: (run: () => void, ms: number) => unknown; clear: (handle: unknown) => void } = { set: (run, ms) => setTimeout(run, ms), clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>) }) {
  let batch = new Map<string, PillItem<Cover>>();
  let stage: PillStage = 'going';
  let view: PillView<Cover> | undefined;
  let timer: unknown;
  const listeners = new Set<() => void>();
  const publish = () => { view = pillView([...batch.values()], stage); for (const listener of listeners) listener(); };
  const clearTimer = () => { if (timer !== undefined) timers.clear(timer); timer = undefined; };

  function end() {
    clearTimer();
    batch = new Map();
    stage = 'going';
    publish();
  }

  function settle() {
    const items = [...batch.values()];
    if (!items.length || !items.every(item => settled(item.state))) {
      clearTimer();
      stage = 'going';
      return;
    }
    if (items.some(item => item.state === 'problem')) {
      clearTimer();
      stage = 'problem';
      return;
    }
    if (stage === 'finished' || stage === 'leaving') return;
    stage = 'finished';
    timer = timers.set(() => {
      stage = 'leaving';
      publish();
      timer = timers.set(end, PILL_LEAVING_MS);
    }, PILL_FINISHED_MS);
  }

  return {
    /** The jobs as they are now. An unfinished job that disappears was stopped, so it leaves the batch. */
    update(items: readonly PillItem<Cover>[]) {
      // a new job after the batch ended its run starts a new batch
      if (stage !== 'going' && items.some(item => !settled(item.state) && !batch.has(item.id))) { clearTimer(); batch = new Map(); stage = 'going'; }
      const present = new Set(items.map(item => item.id));
      for (const [id, item] of batch) if (!present.has(id) && !settled(item.state)) batch.delete(id);
      // finished jobs that belong with ones still running (an album part way through) count; other leftovers aren't news
      const running = new Set(items.filter(item => !settled(item.state) && item.group).map(item => item.group));
      for (const item of items) {
        // jobs are seen while they run, so a settled one the batch never met is old news
        if (!batch.has(item.id) && settled(item.state) && !(item.group && running.has(item.group))) continue;
        // a step retried from the top doesn't take the ring back: it never shows less than it already has
        const shown = batch.get(item.id)?.progress;
        batch.set(item.id, shown !== undefined && !settled(item.state) && (item.progress ?? 0) < shown ? { ...item, progress: shown } : item);
      }
      settle();
      publish();
    },
    /** Lets go of everything that's settled; jobs still running stay. */
    dismiss() {
      for (const [id, item] of batch) if (settled(item.state)) batch.delete(id);
      if (!batch.size) return end();
      settle();
      publish();
    },
    view: () => view,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

/**
 * The ring drawn as SVG circles, one per arc, for both clients: each starts at `rotate` degrees (12 o'clock is -90)
 * and is `length` long on a circle of `circumference`, its first `filled` drawn in color. Past 40 arcs the gaps
 * would vanish, so it becomes one continuous ring.
 */
export function ringArcs(arcs: readonly { fill: number; problem: boolean }[], radius: number) {
  const circumference = 2 * Math.PI * radius;
  const parts = arcs.length > 40 ? [{ fill: arcs.reduce((sum, arc) => sum + arc.fill, 0) / arcs.length, problem: arcs.some(arc => arc.problem) }] : arcs;
  const share = circumference / Math.max(1, parts.length), gap = parts.length > 1 ? Math.min(3, share * 0.3) : 0;
  return { circumference, arcs: parts.map((arc, index) => ({
    rotate: -90 + (index * 360) / parts.length + (gap / 2 / circumference) * 360,
    length: share - gap, filled: (share - gap) * arc.fill, problem: arc.problem,
  })) };
}
