// writes plyr.fm's permission sets (packages/core/src/permission-sets.ts) to lexicons/permission-sets, where
// .tangled/workflows/lexicons.yml publishes them on merge
import { writeFileSync } from 'node:fs';
import { createAuthConfig } from '../packages/core/src/auth-config.ts';

for (const set of createAuthConfig().PERMISSION_SETS) {
	writeFileSync(new URL(`../lexicons/permission-sets/${set.id}.json`, import.meta.url), JSON.stringify(set.doc, null, 2) + '\n');
}
