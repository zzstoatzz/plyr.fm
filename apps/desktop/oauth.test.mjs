import { expect, mock, test } from 'bun:test';
import { createAuthConfig } from '../../packages/core/src/auth-config.ts';
import { oauthMetadata } from '../../packages/core/src/oauth-metadata.ts';

const authConfig = createAuthConfig();
const url = new URL('https://id.example/authorize?request_uri=urn:test');
const abort = mock(async () => {});
class Client {
    constructor(options) { this.options = options; }
    async authorize() { return url; }
    abortRequest = abort;
    initCallback(params, redirect) { return {params, redirect}; }
}
mock.module('desktop-browser-sdk', () => ({BrowserOAuthClient: Client}));
mock.module('$lib/auth-config', () => ({authConfig}));
mock.module('@plyr/next-core/oauth-metadata', () => ({oauthMetadata}));
const { BrowserOAuthClient } = await import('./src/oauth.ts');

test('handoff keeps the native registration through the web callback', async () => {
    const client = await BrowserOAuthClient.load({clientId: 'https://next.plyr.fm/oauth-client-metadata.json'});
    expect(client.options.clientMetadata).toEqual(oauthMetadata(authConfig, 'native'));
    expect(client.options.responseMode).toBe('query');
    const query = 'state=one&code=two%2Bthree';
    const invoke = mock(async () => query);
    globalThis.window = {__TAURI__: {core: {invoke}}};
    const {promise, resolve, reject} = Promise.withResolvers();
    globalThis.location = {replace: resolve};
    client.signInRedirect('artist.test').catch(reject);
    expect(await promise).toBe('/oauth/callback#' + query);
    expect(invoke).toHaveBeenCalledWith('authenticate', {url: url.href});
    const params = new URLSearchParams(query);
    expect(client.initCallback(params)).toEqual({params, redirect: authConfig.NATIVE_REDIRECT_URI});
});

test('cancel releases the pending request and does not navigate', async () => {
    const replace = mock();
    globalThis.location = {replace};
    globalThis.window = {__TAURI__: {core: {invoke: async () => { throw new Error('cancel'); }}}};
    const client = new BrowserOAuthClient({});
    await expect(client.signInRedirect('artist.test')).rejects.toThrow('cancelled');
    expect(abort).toHaveBeenCalledWith(url);
    expect(replace).not.toHaveBeenCalled();
});
