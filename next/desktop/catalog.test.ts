import { expect, test } from 'bun:test';

async function run(body: unknown, args: string[] = []): Promise<{ exit: number; text: string }> {
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => Response.json(body) });
    try {
        const process = Bun.spawn(['bun', 'catalog.ts', ...args], {
            cwd: import.meta.dir,
            env: { ...Bun.env, PUBLIC_API_URL: server.url.origin },
            stderr: 'pipe'
        });
        const text = await new Response(process.stdout).text();
        return {exit: await process.exited, text};
    } finally {
        server.stop(true);
    }
}

test('only ungated public tracks without sensitive labels reach the queue', async () => {
    const track = {
        id: 'track', metadata: { title: '  example ', artist_name: 'artist' },
        media: {}, artist: {profile: {}}, access: {visibility: 'public'}
    };
    const result = await run({ data: [
        track, {...track, access: {visibility: 'private'}},
        {...track, access: {visibility: 'public', gate: {type: 'supporters'}}},
        {...track, moderation: {self_labels: [], operator_labels: ['sexual']}}
    ] });
    expect(result.exit).toBe(0);
    expect(JSON.parse(result.text)).toEqual([{ id: 'track', title: 'example', artist: 'artist' }]);
});

test('only available HTTPS streams reach AVPlayer', async () => {
    for (const [status, url, valid] of [
        ['available', 'https://example.org/audio', true],
        ['gated', 'https://example.org/audio', false],
        ['available', 'file:///etc/hosts', false]
    ] as const) {
        const result = await run({availability: {status, delivery: {url}}}, ['track']);
        expect(result.exit === 0).toBe(valid);
        expect(result.text.trim()).toBe(valid ? JSON.stringify(url) : '');
    }
});

test('a signed-in library only queues public likes', async () => {
    const track = {
        id: 'song', metadata: {title: 'song', artist_name: 'artist'},
        media: {}, artist: {profile: {}}, access: {visibility: 'public'}
    };
    const result = await run({handle: 'artist.test', data: [track, {...track, access: {visibility: 'private'}}]},
        ['page:library:did:plc:example']);
    expect(result.exit).toBe(0);
    expect(JSON.parse(result.text)).toEqual({handle: 'artist.test', latest: [{id:'song', title:'song', artist:'artist'}]});
});
