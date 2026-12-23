import type { StatsOverview, StatsPeople } from './api.ts';

export type StatsBar = StatsPeople['series'][number];

/** The overview's plays added up into the people view's longer bars (both start from the same UTC origin). */
export function foldPlays(overview: StatsOverview | undefined, people: StatsPeople): number[] | undefined {
	if (!overview) return undefined;
	const width = people.bucket_hours * 3_600_000;
	const first = Date.parse(people.series[0]?.start ?? people.start);
	const plays = people.series.map(() => 0);
	for (const entry of overview.series) {
		const at = Math.floor((Date.parse(entry.start) - first) / width);
		if (at >= 0 && at < plays.length) plays[at] += entry.plays;
	}
	return plays;
}

/** The bar picked until someone picks another: the busiest, the latest of equals. */
export function busiestBar(series: StatsBar[]): number | undefined {
	let best: number | undefined;
	series.forEach((entry, index) => {
		const total = entry.likes + entry.adds;
		if (total && (best === undefined || total >= series[best].likes + series[best].adds)) best = index;
	});
	return best;
}

/** What a person in the stats is called: their display name, else a handle that resolves. */
export function personName(people: StatsPeople, did: string): { name: string; handle?: string } {
	const profile = people.profiles[did];
	const handle = profile?.handle && profile.handle !== 'handle.invalid' ? profile.handle : undefined;
	return { name: profile?.display_name?.trim() || handle || 'someone', handle };
}

/** " (counts as 30)" when the bar counts fewer than someone made. */
export const countsAs = (made: number, counted: number) => made > counted ? ` (counts as ${counted.toLocaleString()})` : '';

/** What the daily limit kept out of the totals, or nothing when no one passed it. */
export function leftOut(people: StatsPeople): string | undefined {
	const { likes_over: likes, adds_over: adds } = people;
	if (!likes && !adds) return undefined;
	const most = people.daily_most;
	const from = (count: number) => `from ${count.toLocaleString()} ${count === 1 ? 'person' : 'people'}`;
	const limit = [likes ? `${most} likes` : '', adds ? `${most} playlist adds` : ''].filter(Boolean).join(' and ');
	const over = likes && adds
		? `${likes.toLocaleString()} more likes ${from(people.likers_over)} and ${adds.toLocaleString()} more adds ${from(people.adders_over)}`
		: likes ? `${likes.toLocaleString()} more ${from(people.likers_over)}` : `${adds.toLocaleString()} more ${from(people.adders_over)}`;
	return `counts up to ${limit} a day from each person. ${over} ${(likes || 0) + (adds || 0) === 1 ? 'isn’t' : 'aren’t'} included.`;
}

/** "liked 3 tracks, added 2 to late night and 1 other playlist" */
export function didWhat(entry: StatsBar['people'][number], listName: (uri: string) => string) {
	const liked = entry.likes ? `liked ${entry.likes === 1 ? 'a track' : `${entry.likes.toLocaleString()} tracks`}${countsAs(entry.likes, entry.counted_likes)}` : '';
	const first = entry.lists[0];
	const others = entry.lists.length - 1;
	const added = entry.adds && first
		? `added ${entry.adds === 1 ? (entry.likes ? 'one' : 'a track') : `${entry.adds.toLocaleString()}${entry.likes ? '' : ' tracks'}`}${countsAs(entry.adds, entry.counted_adds)} to ${listName(first.uri)}${others ? ` and ${others} other ${others === 1 ? 'playlist' : 'playlists'}` : ''}`
		: '';
	return [liked, added].filter(Boolean).join(', ');
}
