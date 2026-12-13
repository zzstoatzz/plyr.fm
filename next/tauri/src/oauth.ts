import { BrowserOAuthClient as BrowserClient } from 'desktop-browser-sdk';
import { authConfig } from '$lib/auth-config';
import { oauthMetadata } from '@plyr/next-core/oauth-metadata';

const metadata = oauthMetadata(authConfig, 'native');

type Options = ConstructorParameters<typeof BrowserClient>[0];

export class BrowserOAuthClient extends BrowserClient {
    static async load({ clientId, ...options }: Parameters<typeof BrowserClient.load>[0]) {
        return new BrowserOAuthClient({ ...options, clientMetadata: metadata });
    }

    constructor(options: Options) {
        super({ ...options, clientMetadata: metadata, responseMode: 'query' });
    }

    async signInRedirect(input: string, options?: Parameters<BrowserClient['authorize']>[1]): Promise<never> {
        const url = await this.authorize(input, options);
        const invoke = (window as Window & {
            __TAURI__: {core: {invoke: (name: string, args: {url: string}) => Promise<string>}}
        }).__TAURI__.core.invoke;
        let params: string;
        try {
            params = await invoke('authenticate', {url: url.href});
        } catch {
            void this.abortRequest(url).catch(() => {});
            throw new Error('sign-in was cancelled or could not start');
        }
        location.replace('/oauth/callback#' + params);
        return new Promise<never>(() => {});
    }

    initCallback(params: URLSearchParams) {
        return super.initCallback(params, authConfig.NATIVE_REDIRECT_URI);
    }
}
