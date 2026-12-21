import { json } from '@sveltejs/kit';
import { confidentialOAuthMetadata } from '@plyr/next-core/oauth-metadata';
import { authConfig } from '$lib/auth-config';
import { apiOrigin } from '$lib/api';

export const prerender = true;
export const GET = () => json(confidentialOAuthMetadata(authConfig, apiOrigin));
