import { expect, test } from 'bun:test';
import { callbackParams, clientFor, identifier, logout } from './auth';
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

test('sign out clears the local session even when revocation is offline', async () => {
    const events: string[] = [];
    await logout(async () => events.push('clear'), async () => {
        events.push('revoke');
        throw new Error('offline');
    });
    expect(events).toEqual(['clear', 'revoke']);
    await expect(logout(async () => { throw new Error('locked'); }, async () => {})).rejects.toThrow('locked');
});
