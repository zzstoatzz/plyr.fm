// writes plyr.fm's permission sets (core/src/permission-sets.ts) to next/lexicons, where
// .github/workflows/publish-lexicons.yml publishes them on merge
import { writeFileSync } from 'node:fs';
import { createAuthConfig } from '../core/src/auth-config.ts';

for (const set of createAuthConfig().PERMISSION_SETS) {
	writeFileSync(new URL(`../lexicons/${set.id}.json`, import.meta.url), JSON.stringify(set.doc, null, 2) + '\n');
}
