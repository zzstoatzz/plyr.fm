import { pathPart } from '@plyr/next-core/site-paths';
import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

// who can listen moved into edit track
export const load: PageLoad = ({ params }) => redirect(308, `/edit-track/${pathPart(params.id)}#who-can-listen`);
