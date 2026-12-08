import { useEffect, useRef } from 'react';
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
  const screened = useRef<{ tracks: string; blocked: ReadonlySet<string> } | null>(null);
  useEffect(() => {
    if (!applies) return;
    // a queue rebuilt with the same tracks is the same queue: act once per change, not once per render
    const tracks = player.index + '|' + player.queue.map(track => track.id).join(',');
    const last = screened.current;
    if (last && last.tracks === tracks && last.blocked === blocked) return;
    screened.current = { tracks, blocked };
    const { remove, current } = blockedInQueue(player.queue, player.index, blocked);
    for (const at of remove) player.remove(at);
    if (!current) return;
    if (player.index + 1 < player.queue.length - remove.length) void player.next();
    else player.setPlaying(false);
  });
}
