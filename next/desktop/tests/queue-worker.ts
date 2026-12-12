import { createInterface } from 'node:readline';
import { emptyQueue, enqueue, switchContext, clearPicks, type QueueEntry } from '@plyr/next-core/queue-state';

type Entry = QueueEntry<{ id: string }>;
type Command =
    | { op: 'album'; entries: Entry[]; label: string }
    | { op: 'enqueue'; entry: Entry }
    | { op: 'clearPicks' };

let state = emptyQueue<{ id: string }>();

function execute(command: Command): void {
    switch (command.op) {
        case 'album':
            state = switchContext(state, command.entries, 0, command.label);
            break;
        case 'enqueue':
            state = enqueue(state, command.entry);
            break;
        case 'clearPicks':
            state = clearPicks(state);
            break;
        default:
            throw new Error('unknown command');
    }
}

for await (const line of createInterface({ input: process.stdin })) {
    try {
        execute(JSON.parse(line));
        console.log(JSON.stringify(state));
    } catch {
        console.log(JSON.stringify({ error: 'invalid command' }));
    }
}
