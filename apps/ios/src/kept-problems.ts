import type { PlaybackProblemReport } from '@plyr/next-core/api';

export interface KeptProblem { uri: string | null; at: number; problem: PlaybackProblemReport }
export interface ProblemStorage { read(key: string): string | null; write(key: string, value: string): void }

const KEY = 'playback-problems';
const LIMIT = 10;

/** Failed plays the appview hasn't heard of yet: what breaks a song is often what stops the report too. */
export class KeptProblems {
  private sending = false;
  private readonly storage: ProblemStorage;
  private readonly send: (uri: string | null, problem: PlaybackProblemReport) => Promise<unknown>;
  /** The appview answered and doesn't want it: sending it again won't help. */
  private readonly refused: (error: unknown) => boolean;

  constructor(storage: ProblemStorage, send: KeptProblems['send'], refused: KeptProblems['refused']) {
    this.storage = storage;
    this.send = send;
    this.refused = refused;
  }

  private list(): KeptProblem[] { return JSON.parse(this.storage.read(KEY) ?? '[]') as KeptProblem[]; }

  async report(uri: string | null, problem: PlaybackProblemReport, now = Date.now()) {
    this.storage.write(KEY, JSON.stringify([...this.list(), { uri, at: now, problem }].slice(-LIMIT)));
    await this.flush();
  }

  /** Oldest first; what doesn't arrive stays for the next call. */
  async flush() {
    if (this.sending) return;
    this.sending = true;
    try {
      for (let next = this.list()[0]; next; next = this.list()[0]) {
        const late = Math.round((Date.now() - next.at) / 1000);
        try { await this.send(next.uri, late < 5 ? next.problem : { ...next.problem, trail: `sent ${late}s late | ${next.problem.trail ?? ''}`.slice(0, 1500) }); }
        catch (error) { if (!this.refused(error)) return; }
        const sent = JSON.stringify(next);
        this.storage.write(KEY, JSON.stringify(this.list().filter(item => JSON.stringify(item) !== sent)));
      }
    } finally { this.sending = false; }
  }
}
