import { expect, test } from 'bun:test';
import { edit } from './queue';

const state = { order: [2, 0, 3, 1], index: 1, count: 5 };

test('move, remove and restore preserve playback and history', () => {
    const order = edit({ ...state, op: 'next', at: 3 });
    expect(order).toEqual([2, 0, 1, 3]);
    const remaining = edit({ ...state, order, op: 'remove', at: 2 });
    expect(remaining).toEqual([2, 0, 3]);
    expect(edit({ ...state, order: remaining, op: 'restore' })).toEqual([2, 0, 1, 3, 4]);
});

test('shuffle keeps history, selection and the set of upcoming tracks', () => {
    const order = edit({ ...state, op: 'shuffle' });
    expect(order.slice(0, 2)).toEqual([2, 0]);
    expect(order.slice(2).sort()).toEqual([1, 3]);
});

test('reject invalid edits and invalid snapshots', () => {
    for (const at of [-1, 0, 1, 4, 2.5]) {
        expect(() => edit({ ...state, op: 'remove', at })).toThrow();
    }
    for (const order of [[0, 0], [0, 5], []]) {
        expect(() => edit({ ...state, order, op: 'restore' })).toThrow();
    }
});
