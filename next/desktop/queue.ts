import { createInterface } from 'node:readline';
import { enqueue, moveEntry, removeEntry, shufflePicks, MAX_QUEUE_TRACKS, type QueueState } from '@plyr/next-core/queue-state';

interface Request {
    op: 'next' | 'remove' | 'shuffle' | 'restore';
    at?: number;
    order: number[];
    index: number;
    count: number;
}

function entry(slot: number) {
    return { key: String(slot), track: { slot } };
}

export function edit({op, order, index, count, at}: Request): number[] {
    if (!Number.isInteger(count) || count < 1 || count > MAX_QUEUE_TRACKS ||
        !Number.isInteger(index) || index < 0 || index >= order.length ||
        new Set(order).size !== order.length ||
        order.some(slot => !Number.isInteger(slot) || slot < 0 || slot >= count)) {
        throw new Error('invalid queue');
    }

    let queue: QueueState<{slot: number}> = { entries: order.map(entry), index };
    switch (op) {
        case 'next':
        case 'remove':
            if (at === undefined || !Number.isInteger(at) || at <= index || at >= order.length) {
                throw new Error('invalid position');
            }
            queue = op === 'next' ? moveEntry(queue, at, index + 1) : removeEntry(queue, at);
            break;
        case 'shuffle':
            queue = shufflePicks(queue);
            break;
        case 'restore':
            queue.entries = queue.entries.slice(0, index + 1);
            for (let slot = 0; slot < count; slot++) queue = enqueue(queue, entry(slot));
            break;
        default:
            throw new Error('unknown command');
    }
    return queue.entries.map(item => item.track.slot);
}

if (import.meta.main) {
    for await (const line of createInterface({ input: process.stdin })) {
        try {
            console.log(JSON.stringify(edit(JSON.parse(line))));
        } catch {
            console.log('null');
        }
    }
}
