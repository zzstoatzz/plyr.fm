import type { Track } from './api.ts';

/**
 * What an artist says about their own track, as self-labels on the record.
 * `explicit` is the parental-advisory sense (strong language, violence, sex or drug references):
 * a badge that hides nothing. `sexual` is the atproto adult label: discovery leaves it out.
 */
export function trackSelfLabels({ explicit, sexual }: { explicit?: boolean; sexual?: boolean }): string[] {
	return [...(explicit ? ['explicit'] : []), ...(sexual ? ['sexual'] : [])];
}

export function isExplicit(track: Pick<Track, 'moderation'>): boolean {
	return !!track.moderation?.self_labels.includes('explicit');
}

const SELF_LABELS = 'com.atproto.label.defs#selfLabels';

/** the self-label values on a record, whatever wrote them */
export function recordSelfLabels(record: Record<string, unknown>): string[] {
	const labels = record.labels as { $type?: unknown; values?: unknown } | undefined;
	if (!labels || labels.$type !== SELF_LABELS || !Array.isArray(labels.values)) return [];
	return labels.values.flatMap(value => typeof value?.val === 'string' ? [value.val] : []);
}

/** sets or clears explicit and sexual on a record, keeping any other self-label; undefined leaves one as it is */
export function withTrackSelfLabels(record: Record<string, unknown>, change: { explicit?: boolean; sexual?: boolean }): Record<string, unknown> {
	let values = recordSelfLabels(record);
	for (const [val, on] of [['explicit', change.explicit], ['sexual', change.sexual]] as const) {
		if (on === undefined) continue;
		values = values.filter(value => value !== val);
		if (on) values.push(val);
	}
	const next = { ...record };
	if (values.length) next.labels = { $type: SELF_LABELS, values: values.map(val => ({ val })) };
	else delete next.labels;
	return next;
}
