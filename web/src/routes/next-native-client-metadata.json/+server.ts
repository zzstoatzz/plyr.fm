import { json } from '@sveltejs/kit';
import { createAuthConfig } from '@plyr/next-core/auth-config';
import { oauthMetadata } from '@plyr/next-core/oauth-metadata';
import { authOptions, OLD_SITE_URL } from '$lib/auth-config';

// The native client document as next.plyr.fm published it. Once plyr.fm is the
// site, the edge worker serves this at next.plyr.fm/oauth-native-client-metadata.json,
// so iOS builds still on the old client id keep signing in until they update.
export const prerender = true;
export const GET = () => json(oauthMetadata(createAuthConfig({ ...authOptions, siteUrl: OLD_SITE_URL }), 'native'));
