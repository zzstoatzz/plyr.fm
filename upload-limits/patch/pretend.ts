// test only: a made-up account on a made-up account server that lives in this file. nothing leaves the phone.
import { Alert } from 'react-native';
import { File as LocalFile, Paths } from 'expo-file-system';

export const DID = 'did:plc:pretendpretendpretend22' as const;
export const LIMIT = 100_000_000;
const log = new LocalFile(Paths.document, 'asked.txt');
const lines: string[] = [log.exists ? log.textSync() : '', '-- opened'];
export function note(line: string) {
  lines.push(line);
  try { log.write(lines.join('\n') + '\n'); } catch {}
}
let picked = '';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export const agent = {
  async handle(target: string, init?: RequestInit): Promise<Response> {
    const url = new URL(target, 'https://pretend.invalid'), method = (init?.method ?? 'GET').toUpperCase(), name = url.pathname.replace('/xrpc/', '');
    if (name === 'com.atproto.server.describeServer') { note(`describeServer -> ${LIMIT}`); return json({ did: 'did:web:pretend.invalid', availableUserDomains: [], blobUploadLimit: LIMIT }); }
    if (name === 'com.atproto.server.getServiceAuth') { if (!url.searchParams.get('lxm')?.includes('jam')) note(`storage asked: ${url.searchParams.get('lxm')} (${picked})`); return json({ error: 'InvalidRequest', message: 'pretend server stops here' }, 400); }
    if (name === 'com.atproto.repo.uploadBlob') {
      note(`account server got a file (${picked})`);
      return picked === 'refused' ? json({ error: 'PayloadTooLarge', message: 'request entity too large' }, 413) : json({ error: 'InvalidRequest', message: 'pretend server stops here' }, 400);
    }
    if (name === 'com.atproto.repo.listRecords') return json({ records: [] });
    if (method === 'GET') return json({ error: 'RecordNotFound', message: 'not found' }, 400);
    note(`write: ${name}`);
    return json({ error: 'InvalidRequest', message: 'pretend server stops here' }, 400);
  }
};

const real = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const method = (init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase();
  if (url === `https://plc.directory/${DID}`) return json({ '@context': ['https://www.w3.org/ns/did/v1'], id: DID, alsoKnownAs: ['at://tester.example.com'], verificationMethod: [], service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://pretend.invalid' }] });
  if (/^https?:/.test(url) && method !== 'GET' && method !== 'HEAD') { note(`blocked: ${method} ${url.split('?')[0]}`); throw new TypeError('off in tests'); }
  return real(input, init);
}) as typeof fetch;

const names = { big: 'long mix.wav', small: 'short song.wav', refused: 'refused song.wav' };
async function take(kind: keyof typeof names) {
  const to = new LocalFile(Paths.cache, names[kind]);
  if (!to.exists) await new LocalFile(Paths.bundle, `${kind}.wav`).copy(to);
  return { name: names[kind], uri: to.uri, type: 'audio/wav', size: to.size, arrayBuffer: () => to.arrayBuffer() };
}
export function pick() {
  return new Promise<Awaited<ReturnType<typeof take>>[]>(resolve => {
    const choice = (text: string, kinds: (keyof typeof names)[]) => ({ text, onPress: async () => { picked = text; const files = await Promise.all(kinds.map(take)); files.forEach(file => note(`picked ${file.name}, ${file.size} bytes`)); resolve(files); } });
    Alert.alert('pick for the test', undefined, [choice('big', ['big']), choice('small', ['small']), choice('refused', ['refused']), choice('both', ['small', 'big'])]);
  });
}
