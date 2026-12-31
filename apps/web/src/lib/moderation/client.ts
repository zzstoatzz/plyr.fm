import { createModerationClient, type ModerationClient } from '@plyr/next-core/moderation';
import type { Agent } from '@plyr/next-core/auth-state';
import { apiOrigin } from '$lib/api';
import { authConfig } from '$lib/auth-config';

/** Fixed operators can use the queue without a group proof. */
const moderators = new Set((import.meta.env.PUBLIC_MODERATOR_DIDS || 'did:plc:xbtmt2zjwlrfegqvch7fboei').split(',').map((value: string) => value.trim()).filter(Boolean));
export function isModerator(did: string | null): boolean { return !!did && moderators.has(did); }

const memberClients = new WeakMap<Agent, ModerationClient>();
const standardClients = new WeakMap<Agent, ModerationClient>();
export function moderation(agent: Agent, useGroup = false): ModerationClient {
	const clients = useGroup ? memberClients : standardClients;
	let client = clients.get(agent);
	if (!client) clients.set(agent, client = createModerationClient(agent, { group: useGroup ? authConfig.MODERATION_GROUP : undefined, apiOrigin, audience: authConfig.MODERATION_AUDIENCE, methods: authConfig.MODERATION_METHODS }));
	return client;
}
