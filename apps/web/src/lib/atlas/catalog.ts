import type { AtlasData } from '@plyr/next-core/atlas/types';
import { loadAtlas as load } from '@plyr/next-core/atlas/load';
import { api } from '$lib/api';

export { atlasSummary } from '@plyr/next-core/atlas/load';

let last: AtlasData | undefined;
/** What `loadAtlas` last answered, for a page that comes back and must draw at once. */
export const lastAtlas = () => last;
export const loadAtlas = () => load(api.atlas).then(value => last = value);
