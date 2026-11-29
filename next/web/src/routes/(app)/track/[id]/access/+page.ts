import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

// who can listen moved into edit track
export const load: PageLoad = ({ params }) => redirect(308, `/edit-track/${encodeURIComponent(params.id)}#who-can-listen`);
