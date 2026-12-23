import { error } from '@sveltejs/kit';
import { iconPackUri, loadIconPack } from '@plyr/next-core/icon-packs';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ params }) => {
	let pack;
	try { pack = await loadIconPack(iconPackUri(params.did, params.rkey)); }
	catch { error(503, "couldn't load that icon pack. try again in a moment."); }
	if (!pack) error(404, "we couldn't find that icon pack");
	return { pack };
};
