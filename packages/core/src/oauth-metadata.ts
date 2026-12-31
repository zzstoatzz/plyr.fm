import { TEAL_SCOPE_PARTS } from './teal-scrobble.ts';
import { ICON_PACK_SCOPE_PARTS } from './icon-packs.ts';
import type { AuthConfig } from './auth-config.ts';
import { IDENTITY_SCOPE } from './labeler-identity.ts';

/** every scope part this client registers; a request may ask only for these */
export function registeredScopeParts(config: Pick<AuthConfig, 'MODERATION_GROUP' | 'SCOPE_PARTS' | 'MODERATOR_SCOPE_PARTS' | 'GRANULAR_SCOPE_PARTS' | 'GRANULAR_MODERATOR_PARTS' | 'PERMISSION_SETS' | 'ALIAS_SCOPE_PARTS'>): string[] {
	// teal's, the icon pack and the moderator grants are only ever added on top of a session; identity only on
	// the moderation account's own sign-in, to point it at next's labeler. the part-by-part
	// wording stays registered beside the sets, so sessions that hold it can still upgrade
	// the services' other names come first, so an upgrade reads a held grant as the name sign-in asks for
	return [...new Set([...config.ALIAS_SCOPE_PARTS, ...config.SCOPE_PARTS, ...config.PERMISSION_SETS.map(set => set.include), ...config.GRANULAR_SCOPE_PARTS,
		...TEAL_SCOPE_PARTS, ...ICON_PACK_SCOPE_PARTS, ...config.MODERATOR_SCOPE_PARTS, ...config.GRANULAR_MODERATOR_PARTS, ...(config.MODERATION_GROUP ? [config.MODERATION_GROUP.scope] : []), IDENTITY_SCOPE])];
}

export function oauthMetadata(config: AuthConfig, applicationType: 'web' | 'native') {
	const { SITE_URL, NATIVE_REDIRECT_URI } = config;
	const native = applicationType === 'native';
	const filename = native ? 'oauth-native-client-metadata.json' : 'oauth-client-metadata.json';
	return {
		client_id: `${SITE_URL}/${filename}`,
		client_name: 'plyr.fm',
		client_uri: SITE_URL,
		redirect_uris: [native ? NATIVE_REDIRECT_URI : `${SITE_URL}/oauth/callback`],
		scope: registeredScopeParts(config).join(' '),
		grant_types: ['authorization_code', 'refresh_token'],
		response_types: ['code'],
		token_endpoint_auth_method: 'none',
		application_type: applicationType,
		dpop_bound_access_tokens: true
	};
}

/**
 * The opt-in confidential web client ("remember me longer"). Same
 * app, same scopes and redirect; it authenticates to authorization servers with
 * a private_key_jwt the api signs (client-assertion.ts). The browser still holds
 * the DPoP key and tokens and writes to the PDS itself.
 */
export const CONFIDENTIAL_METADATA_FILE = 'oauth-confidential-client-metadata.json';

export function confidentialOAuthMetadata(config: AuthConfig, apiOrigin: string) {
	return {
		...oauthMetadata(config, 'web'),
		client_id: `${config.SITE_URL}/${CONFIDENTIAL_METADATA_FILE}`,
		token_endpoint_auth_method: 'private_key_jwt',
		token_endpoint_auth_signing_alg: 'ES256',
		jwks_uri: `${apiOrigin}/oauth/jwks.json`
	};
}
