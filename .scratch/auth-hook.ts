
// throwaway sim hook: sign the fixture account in without a password (never committed)
if (__DEV__ && process.env.EXPO_PUBLIC_WALL_FIXTURE_DID) {
	setTimeout(() => setAuth(process.env.EXPO_PUBLIC_WALL_FIXTURE_DID!, { handle: async () => new Response('{"records":[],"spaces":[],"cursor":null}', { headers: { 'content-type': 'application/json' } }) } as any, REGISTERED_SCOPE.join(' ')), 4000);
}
