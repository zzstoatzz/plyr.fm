import type { AtClientName } from '@plyr/next-core/at-clients';
import blacksky from '$lib/assets/at-clients/blacksky.png';
import bsky from '$lib/assets/at-clients/bsky.png';
import parfait from '$lib/assets/at-clients/parfait.png';
import pdsls from '$lib/assets/at-clients/pdsls.png';
import reddwarf from '$lib/assets/at-clients/reddwarf.png';
import witchsky from '$lib/assets/at-clients/witchsky.png';

/** bundled copies of each app's own icon (64px). hotlinking broke when an app moved its favicon (witchsky's /favicon.ico became a 404). */
export const atClientIcon: Record<AtClientName, string> = { bsky, blacksky, witchsky, reddwarf, parfait, pdsls };
