import { createMMKV } from 'react-native-mmkv';

const storage = createMMKV({ id: 'plyr-next' });

export function readLocal(key: string): string | null {
	return storage.getString(key) ?? null;
}
export function writeLocal(key: string, value: string) {
	storage.set(key, value);
}
export const deviceStore = { read: readLocal, write: writeLocal };
export function removeLocal(key: string) {
	storage.remove(key);
}

/** the account this device is signed in to, known before its session is back */
export const ACTIVE_KEY = 'plyr-next:active-did';
export const returningDid = () => readLocal(ACTIVE_KEY);

// the OAuth library's own session store (expo-atproto-oauth-client's SessionStore), keyed by did
const sessions = createMMKV({ id: 'expo-atproto-oauth-client.session' });
/** dids this phone still holds a session for, read without refreshing anything */
export function storedSessionDids(): Set<string> {
	return new Set(sessions.getAllKeys());
}
