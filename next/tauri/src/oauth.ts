import { BrowserOAuthClient as BrowserClient } from 'desktop-browser-sdk';
import { authConfig } from '$lib/auth-config';
import { oauthMetadata } from '@plyr/next-core/oauth-metadata';

declare global {
    interface Window {
        __TAURI__: {core: {invoke: (name: 'authenticate', args: {url: string}) => Promise<string>}};
    }
}

const redirect = 'fm.plyr.next:/oauth/callback';
if (authConfig.NATIVE_REDIRECT_URI !== redirect) throw new Error('incorrect desktop OAuth registration');

type Options = ConstructorParameters<typeof BrowserClient>[0];

const metadata: Options['clientMetadata'] = {
    ...oauthMetadata(authConfig, 'native'),
    redirect_uris: [redirect],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none'
};

export class BrowserOAuthClient extends BrowserClient {
    static async load({ clientId, ...options }: Parameters<typeof BrowserClient.load>[0]) {
        return new BrowserOAuthClient(options);
    }

    constructor(options: Options) {
        super({ ...options, clientMetadata: metadata, responseMode: 'query' });
    }

    async signInRedirect(input: string, options?: Parameters<BrowserClient['authorize']>[1]): Promise<never> {
        const url = await this.authorize(input, options);
        let params: string;
        try {
            params = await window.__TAURI__.core.invoke('authenticate', {url: url.href});
        } catch {
            void this.abortRequest(url).catch(() => {});
            throw new Error('sign-in was cancelled or could not start');
        }
        location.replace('/oauth/callback#' + params);
        return new Promise<never>(() => {});
    }

    initCallback(params: URLSearchParams) {
        return super.initCallback(params, redirect);
    }
}
