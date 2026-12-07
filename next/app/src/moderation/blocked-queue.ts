import { useEffect, useRef } from 'react';
import type { Track } from '@plyr/next-core/api';
import { blockedInQueue } from '@plyr/next-core/blocked-accounts';
import type { Playback } from '../playback-context';
import { useBlocked } from './blocking';

/**
 * One gate for everything that fills the queue (shuffle, starters, keep playing, another device):
 * upcoming tracks by blocked accounts leave it as they arrive, and one of theirs playing now is
 * skipped, or stopped when nothing is left. A jam's queue is shared, so it is left alone.
 */
export function useBlockedQueue(player: Playback, applies: boolean) {
  const blocked = useBlocked();
  const screened = useRef<{ queue: Track[]; index: number; blocked: ReadonlySet<string> } | null>(null);
  useEffect(() => {
    if (!applies) return;
    const last = screened.current;
    if (last && last.queue === player.queue && last.index === player.index && last.blocked === blocked) return;
    screened.current = { queue: player.queue, index: player.index, blocked };
    const { remove, current } = blockedInQueue(player.queue, player.index, blocked);
    for (const at of remove) player.remove(at);
    if (!current) return;
    if (player.index + 1 < player.queue.length - remove.length) void player.next();
    else player.setPlaying(false);
  });
}
