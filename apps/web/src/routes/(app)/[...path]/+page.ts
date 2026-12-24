import { error } from '@sveltejs/kit';

/**
 * Any address no other page claims. As a page of its own the not-found screen stays inside the app: without it
 * SvelteKit leaves for the address, which stops what's playing and ends on a bare "404 Not Found".
 */
export const load = () => error(404, "there's nothing at this address.");
