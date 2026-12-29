import { BrowserOAuthClient as BrowserClient } from '@atproto/oauth-client-browser';
import { authConfig } from './auth-config';
import { oauthMetadata } from '@plyr/next-core/oauth-metadata';
import { PlainError } from '@plyr/next-core/plain-error';

const redirect = authConfig.NATIVE_REDIRECT_URI as `${string}.${string}:/${string}`;

type Options = ConstructorParameters<typeof BrowserClient>[0];

const metadata: Options['clientMetadata'] = {
	...oauthMetadata(authConfig, 'native'),
	redirect_uris: [redirect],
	grant_types: ['authorization_code', 'refresh_token'],
	response_types: ['code'],
	token_endpoint_auth_method: 'none'
};

/** the window came back to the front and stayed on this page: nobody finished signing in */
function cameBackWithout(): Promise<never> {
	return new Promise((_, reject) => {
		window.addEventListener('blur', () => window.addEventListener('focus', () =>
			setTimeout(() => reject(new PlainError('sign-in was not finished. try again.')), 3_000), { once: true }), { once: true });
	});
}

/**
 * The desktop app is this same site in its own window (apps/desktop). It signs in as an installed app does:
 * the account host opens in your browser, which hands the answer back to the app, which opens /oauth/callback here.
 */
export class BrowserOAuthClient extends BrowserClient {
	static async load({ clientId, ...options }: Parameters<typeof BrowserClient.load>[0]) {
		return new BrowserOAuthClient(options);
	}

	constructor(options: Options) {
		super({ ...options, clientMetadata: metadata, responseMode: 'query' });
	}

	async signInRedirect(input: string, options?: Parameters<BrowserClient['authorize']>[1]): Promise<never> {
		const url = await this.authorize(input, options);
		const unfinished = cameBackWithout();
		// the app opens any address that isn't ours in the browser, and this page stays
		location.href = url.href;
		return unfinished;
	}

	initCallback(params: URLSearchParams) {
		return super.initCallback(params, redirect);
	}
}
