import { expect, mock, test } from 'bun:test';
import { createAuthConfig } from '../../packages/core/src/auth-config.ts';
import { oauthMetadata } from '../../packages/core/src/oauth-metadata.ts';
import { PlainError } from '../../packages/core/src/plain-error.ts';

const authConfig = createAuthConfig();
const url = new URL('https://id.example/authorize?request_uri=urn:test');
class Client {
    constructor(options) { this.options = options; }
    async authorize() { return url; }
    initCallback(params, redirect) { return {params, redirect}; }
}
mock.module('@atproto/oauth-client-browser', () => ({BrowserOAuthClient: Client}));
mock.module('../web/src/lib/auth-config', () => ({authConfig}));
mock.module('@plyr/next-core/oauth-metadata', () => ({oauthMetadata}));
mock.module('@plyr/next-core/plain-error', () => ({PlainError}));
const { BrowserOAuthClient } = await import('../web/src/lib/desktop-app.ts');

test('the desktop app signs in as an installed app, through the browser', async () => {
    const client = await BrowserOAuthClient.load({clientId: 'https://plyr.fm/oauth-client-metadata.json'});
    expect(client.options.clientMetadata).toEqual(oauthMetadata(authConfig, 'native'));
    expect(client.options.responseMode).toBe('query');
    globalThis.window = new EventTarget();
    globalThis.location = {};
    client.signInRedirect('artist.test').catch(() => {});
    await Promise.resolve();
    expect(location.href).toBe(url.href);
    const params = new URLSearchParams('state=one&code=two%2Bthree');
    expect(client.initCallback(params)).toEqual({params, redirect: authConfig.NATIVE_REDIRECT_URI});
});

test('coming back without finishing says so', async () => {
    globalThis.window = new EventTarget();
    globalThis.location = {};
    const signIn = new BrowserOAuthClient({}).signInRedirect('artist.test');
    await Promise.resolve();
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('focus'));
    await expect(signIn).rejects.toThrow('not finished');
});
