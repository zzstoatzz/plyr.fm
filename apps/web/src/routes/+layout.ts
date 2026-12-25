import { painting } from '$lib/first-screen';

// The app renders in the browser. The first-screen build (scripts/build-edge.mjs) renders the same pages
// on the server instead, as plain HTML without scripts, for the edge worker to send ahead of the app.
export const ssr = painting;
export const csr = !painting;
export const prerender = false;
