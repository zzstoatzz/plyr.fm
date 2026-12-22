import { GRANULAR_SCOPE_PARTS } from './auth-config';
import { setAuth } from './auth-state';
import { DID, handle } from './sim-fixture-repo';
export function activateFixture() { setAuth(DID, { handle }, GRANULAR_SCOPE_PARTS.join(' ')); }
