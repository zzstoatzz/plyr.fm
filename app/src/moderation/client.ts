import { createModerationClient, type ModerationClient } from '@plyr/next-core/moderation';
import type { Agent } from '../auth-state';
import { MODERATION_AUDIENCE, MODERATION_METHODS } from '../auth-config';
import { API_URL } from '../config';

const clients = new WeakMap<Agent, ModerationClient>();
export function moderation(agent: Agent): ModerationClient {
  let client = clients.get(agent);
  if (!client) clients.set(agent, client = createModerationClient(agent, { apiOrigin: API_URL, audience: MODERATION_AUDIENCE, methods: MODERATION_METHODS }));
  return client;
}
