import type { Agent } from './auth-state.ts';
import { PlainError } from './plain-error.ts';

/** What a listener can say is wrong; the server keeps the same list. */
export const REPORT_REASONS = [
	{ value: 'copyright', label: "someone else's music", detail: 'uploaded without the rights to it' },
	{ value: 'sexual', label: "sexual content that isn't marked", detail: 'should be behind the sensitive audio setting' },
	{ value: 'spam', label: 'spam', detail: 'junk, ads or the same thing over and over' },
	{ value: 'harassment', label: 'harassment or hate', detail: '' },
	{ value: 'impersonation', label: 'pretending to be someone', detail: '' },
	{ value: 'other', label: 'something else', detail: '' }
] as const;
export type ReportReason = (typeof REPORT_REASONS)[number]['value'];

/** The server counts bytes, not characters. */
export const REPORT_DETAIL_LIMIT = 2000;
export const noteTooLong = (text: string) => new TextEncoder().encode(text.trim()).length > REPORT_DETAIL_LIMIT;

export type Decision = 'acknowledged' | 'override_allow' | 'override_exclude' | 'override_clear' | 'reopened' | 'label_applied' | 'label_negated';

export type QueuePerson = { did: string; handle: string | null; displayName: string | null };

/** The entry that says why a subject is in the queue: its newest report, else its newest flag. */
export type QueueWhy = {
	action: 'reported' | 'flagged_by_scan' | 'flagged_by_rule' | string;
	/** a reporter's DID, or `scan:audd`, `scan:cover`, `rule:volume`... */
	actor: string;
	reasonType: string | null;
	/** a reporter's note, or what a scan or rule found, one finding a line */
	reason: string | null;
	reporter: QueuePerson | null;
	createdAt: number;
};

/** What the written rules made of an item's newest review (services/moderation). */
export type RuleVerdict = {
	/** a rule's name, or `none` when no rule fit and a person has to decide */
	rule: string;
	/** the decision the rule made or would make, or `hand_off` */
	verdict: 'acknowledged' | 'override_allow' | 'override_exclude' | 'hand_off' | string;
	mode: 'dry_run' | 'on' | string;
	/** the rule's reason, or what a person has to decide */
	note: string;
	createdAt: number;
};

export type QueueItem = {
	cursor: number;
	subject: string;
	openedAt: number;
	openCount: number;
	reasonTypes: string[];
	/** a track's title, an album or playlist's name, an account's display name */
	trackTitle: string | null;
	trackOwner: string | null;
	decision: string | null;
	/** set when the subject is an album or playlist */
	listType?: 'album' | 'playlist' | null;
	owner?: QueuePerson | null;
	/** a track's cover, an account's avatar */
	imageUrl?: string | null;
	why?: QueueWhy | null;
	/** someone reported it, as opposed to only a scan or rule */
	reported?: boolean;
	/** set on done items: what closed it and when */
	closedAction?: string | null;
	closedAt?: number | null;
	/** who closed it: a moderator's DID or `rule:<name>`; `closedVia` names the agent key */
	closedBy?: string | null;
	closedVia?: string | null;
	rule?: RuleVerdict | null;
};

/** A rule's name as people read it: `own_work` → `own work`. */
export const ruleName = (name: string) => name.replace(/_/g, ' ');
/** Who a rule verdict is from: triage is Claude reading what no rule fit. */
export const ruleWho = (name: string) => (name === 'triage' ? 'claude' : `the ${ruleName(name)} rule`);

const verdictLabel: Record<string, string> = { acknowledged: 'nothing wrong', override_allow: 'allow', override_exclude: 'keep it off feeds' };
/** What a rule did or would do, in a few words. */
export function ruleSays(rule: RuleVerdict | null | undefined): string | null {
	if (!rule || rule.verdict === 'hand_off') return null;
	const who = rule.rule === 'triage' ? 'claude' : 'rule';
	return `${who} ${rule.mode === 'dry_run' ? 'would say' : 'said'}: ${verdictLabel[rule.verdict] ?? rule.verdict}`;
}

export type AgentKey = { id: number; name: string; createdAt: number; lastUsedAt: number | null };

export type QueueState = 'waiting' | 'done';
export type QueueSource = 'all' | 'reports' | 'automatic';
export type QueueOrder = 'oldest' | 'newest';
export type QueueQuery = { cursor?: string; state?: QueueState; source?: QueueSource; order?: QueueOrder; subject?: string; owner?: string };
export type QueueCounts = { waiting: number; reports: number; automatic: number };

const reasonLabel = (value: string | null | undefined) => REPORT_REASONS.find(option => option.value === value)?.label ?? 'something else';

/** One line on why an item is in the queue, as the list shows it. */
export function queueWhy(why: QueueWhy | null | undefined): string {
	if (!why) return 'flagged automatically';
	const first = why.reason?.trim().split('\n')[0]?.trim() ?? '';
	if (why.action === 'reported') return first ? `${reasonLabel(why.reasonType)} · "${first}"` : reasonLabel(why.reasonType);
	if (why.actor === 'scan:cover') return first ? `cover: ${first}` : 'the cover check flagged it';
	if (why.action === 'flagged_by_scan') return first ? `sounds like ${first.replace(' - ', ' – ')}` : 'matched a recording';
	return first || 'flagged automatically';
}

/** Who or what put it here, for the review's "why it's here" box. */
export function queueWhySource(why: QueueWhy | null | undefined): string {
	if (!why) return 'flagged automatically';
	if (why.action === 'reported') return `reported by ${why.reporter?.displayName ?? why.reporter?.handle ?? 'someone'}`;
	if (why.actor === 'scan:cover') return 'the cover check';
	if (why.action === 'flagged_by_scan') return 'the recording check';
	if (why.actor === 'rule:volume') return 'lots of uploads at once';
	return 'flagged automatically';
}

export type SubjectEvent = {
	id: number;
	subject: string;
	action: string;
	actor: string;
	reasonType: string | null;
	reason: string | null;
	labelValue: string | null;
	/** the agent key a moderator acted through */
	via?: string | null;
	createdAt: number;
};

export type ModerationConfig = {
	apiOrigin: string;
	group?: { audience: string; method: string };
	audience: string;
	methods: { createReport: string; getQueue: string; getSubject: string; emitEvent: string; createAgentKey: string; listAgentKeys: string; revokeAgentKey: string };
};

/** The server answered, but not with what was asked for; `code` is its error name. */
export class ModerationError extends PlainError {
	readonly code: string;
	readonly status: number;
	constructor(message: string, code: string, status: number) {
		super(message);
		this.code = code;
		this.status = status;
	}
}

const messages: Record<string, string> = {
	RateLimitExceeded: "you've sent a lot of reports recently. try again in a while.",
	UnknownSubject: "we couldn't find this anymore. it may have been deleted.",
	Forbidden: 'only moderators can see this.',
	InvalidLabel: "that label doesn't fit here.",
	LabelerUnavailable: "labels aren't switched on yet.",
	UnsupportedSubject: 'allow and hide only work on tracks for now.',
	TooManyKeys: 'remove a key before making another.',
	UnknownKey: 'that key is already gone.',
	InvalidRequest: "that didn't go through. shorten the note and try again.",
	ServiceUnavailable: "moderation isn't reachable right now. try again in a minute."
};

export function createModerationClient(agent: Agent, config: ModerationConfig) {
	async function token(aud: string, lxm: string, signal?: AbortSignal): Promise<string> {
		const auth = new URLSearchParams({ aud, lxm });
		const issued = await agent.handle(`/xrpc/com.atproto.server.getServiceAuth?${auth}`, { signal });
		const grant: unknown = issued.ok ? await issued.json() : null;
		if (!grant || typeof grant !== 'object' || !('token' in grant) || typeof grant.token !== 'string') {
			throw new ModerationError('sign in again to continue.', 'GrantRequired', issued.status);
		}
		return grant.token;
	}

	async function call(method: string, init: RequestInit & { query?: Record<string, string> } = {}, signal?: AbortSignal): Promise<unknown> {
		const headers: Record<string, string> = { authorization: `Bearer ${await token(config.audience, method, signal)}` };
		if (config.group && method !== config.methods.createReport) {
			headers['x-group-proof'] = await token(config.group.audience, config.group.method, signal);
		}
		if (init.body) headers['content-type'] = 'application/json';
		const query = init.query ? `?${new URLSearchParams(init.query)}` : '';
		const response = await fetch(`${config.apiOrigin}/xrpc/${method}${query}`, {
			method: init.method ?? 'GET',
			body: init.body,
			signal,
			headers,
			redirect: 'error'
		});
		const body: unknown = await response.json().catch(() => null);
		if (response.ok) return body;
		const code = body && typeof body === 'object' && 'error' in body && typeof body.error === 'string' ? body.error : 'Failed';
		throw new ModerationError(messages[code] ?? "that didn't go through. try again.", code, response.status);
	}

	return {
		/** Duplicates within a day look the same as a new report. */
		async report(subject: string, reason: ReportReason, detail: string, signal?: AbortSignal): Promise<void> {
			const trimmed = detail.trim();
			await call(config.methods.createReport, { method: 'POST', body: JSON.stringify({ subject, reasonType: reason, ...(trimmed ? { reason: trimmed } : {}) }) }, signal);
		},
		/** The first page of a list also carries `counts` for the filters. */
		async queue(options: QueueQuery = {}, signal?: AbortSignal): Promise<{ items: QueueItem[]; cursor?: string; counts?: QueueCounts }> {
			const query = Object.fromEntries(Object.entries(options).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== ''));
			const body = await call(config.methods.getQueue, { query }, signal) as { items?: QueueItem[]; cursor?: string; counts?: QueueCounts };
			return { items: body.items ?? [], cursor: body.cursor, counts: body.counts };
		},
		async subject(subject: string, signal?: AbortSignal): Promise<SubjectEvent[]> {
			const body = await call(config.methods.getSubject, { query: { subject } }, signal) as { events?: SubjectEvent[] };
			return body.events ?? [];
		},
		async decide(subject: string, action: Decision, options: { reason?: string; value?: string } = {}, signal?: AbortSignal): Promise<void> {
			const reason = options.reason?.trim();
			await call(config.methods.emitEvent, { method: 'POST', body: JSON.stringify({ subject, action, ...(reason ? { reason } : {}), ...(options.value ? { value: options.value } : {}) }) }, signal);
		},
		async agentKeys(signal?: AbortSignal): Promise<AgentKey[]> {
			const body = await call(config.methods.listAgentKeys, {}, signal) as { keys?: AgentKey[] };
			return body.keys ?? [];
		},
		/** The key is in the answer this once; the server keeps only its hash. */
		async makeAgentKey(name: string, signal?: AbortSignal): Promise<{ id: number; name: string; key: string }> {
			return await call(config.methods.createAgentKey, { method: 'POST', body: JSON.stringify({ name: name.trim() }) }, signal) as { id: number; name: string; key: string };
		},
		async revokeAgentKey(id: number, signal?: AbortSignal): Promise<void> {
			await call(config.methods.revokeAgentKey, { method: 'POST', body: JSON.stringify({ id }) }, signal);
		}
	};
}
export type ModerationClient = ReturnType<typeof createModerationClient>;
