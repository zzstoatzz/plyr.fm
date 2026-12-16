import { PlainError } from './plain-error.ts';
import { postCoordinator } from './coordinator-post.ts';
import type { AuthConfig } from './auth-config.ts';
import type { Auth } from './auth-state.ts';
import type { QueueSeed } from './personal-playback.ts';

export function createQueueAdmission(
  { JAM_COORDINATOR_URL, JAM_JOIN_METHOD, JAM_SERVICE_AUDIENCE }: AuthConfig,
  coordinatorHeaders: Record<string, string> = {},
  device = '',
) {
  async function joinPersonalQueue(auth: Pick<Auth<unknown>, 'agent' | 'did'>, clientId: string, initial: QueueSeed | undefined, resumePlaying: boolean) {
    if (!auth.agent || !auth.did) throw new PlainError('sign in to save your queue across devices');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const identity = await auth.agent.handle(`/xrpc/com.atproto.server.getServiceAuth?${new URLSearchParams({ aud: JAM_SERVICE_AUDIENCE, lxm: JAM_JOIN_METHOD })}`, { signal: controller.signal });
      if (!identity.ok) throw new PlainError('sign in again to save your queue across devices');
      const service: unknown = await identity.json();
      if (!service || typeof service !== 'object' || !('token' in service) || typeof service.token !== 'string') throw new PlainError('could not authorize your queue');
      const response = await postCoordinator(`${JAM_COORDINATOR_URL}/v1/playback/join`, {
        signal: controller.signal, headers: { 'content-type': 'application/json', ...coordinatorHeaders },
        body: JSON.stringify({ serviceToken: service.token, clientId, initial, resumePlaying, ...(device ? { device } : {}) }),
      });
      const body: unknown = await response.json();
      if (!response.ok || !body || typeof body !== 'object' || !('ticket' in body) || typeof body.ticket !== 'string'
        || !('connectionId' in body) || typeof body.connectionId !== 'string') throw new PlainError('could not connect to your saved queue');
      const socket = new URL('/v1/jams/socket', JAM_COORDINATOR_URL);
      socket.protocol = socket.protocol === 'https:' ? 'wss:' : 'ws:';
      socket.searchParams.set('ticket', body.ticket);
      return { ticket: body.ticket, websocketUrl: socket.toString(), connectionId: body.connectionId };
    } finally { clearTimeout(timer); }
  }
  return joinPersonalQueue;
}
