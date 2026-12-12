import { expect, test } from 'bun:test';
import { callbackParams, clientFor, identifier } from './auth';
import { createAuthConfig } from '@plyr/next-core/auth-config';

test('normalize handles while preserving DID case', () => {
    expect(identifier(' @Artist.Example ')).toBe('artist.example');
    expect(identifier('at://did:plc:AbC')).toBe('did:plc:AbC');
    expect(() => identifier('https://artist.example')).toThrow();
});

test('reject other callback origins and missing state', () => {
    const url = createAuthConfig().NATIVE_REDIRECT_URI;
    expect(callbackParams(url + '?state=one').get('state')).toBe('one');
    for (const invalid of [url, url+'?code=only', 'other:/oauth/callback?state=one', url+'/extra?state=one']) {
        expect(() => callbackParams(invalid)).toThrow();
    }
});

test('unknown authorization state cannot establish a session', async () => {
    const client = clientFor();
    await expect(client.callback(new URLSearchParams({state:'expired',code:'stale',iss:'https://example.org'}))).rejects.toThrow();
});
