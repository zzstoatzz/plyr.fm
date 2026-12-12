import { createApi, type Track } from '@plyr/next-core/api';
import { displayUrl, trackArtwork } from '@plyr/next-core/artwork';

const api = createApi(process.env.PUBLIC_API_URL || 'https://api.next.plyr.fm', () => '',
    process.env.PUBLIC_NSID_PREFIX || undefined);

export function visible(track: Track): boolean {
    const labels = track.moderation;
    return track.access.visibility === 'public' && !track.access.gate &&
        !labels?.self_labels.length && !labels?.operator_labels.length;
}

function tracks(items: Track[]) {
    return items.filter(visible).map(track => {
        const cover = trackArtwork(track);
        return {
            id: track.id,
            title: track.metadata.title.trim() || 'untitled',
            artist: track.metadata.artist_name || track.artist.profile.display_name || track.artist.profile.handle,
            duration: track.metadata.duration_seconds,
            plays: track.metrics?.play_count,
            likes: track.metrics?.like_count,
            created: track.metadata.created_at?.slice(5, 10),
            cover: cover && displayUrl(cover, 48, 2)
        };
    });
}

export function spotlight(items: Track[], now: number) {
    const top = items[Math.floor(now / 604800000) % items.length];
    if (!top) return [];
    const artist = items.filter(track => track.artist.did === top.artist.did);
    const cover = artist.find(track => track.media.artwork?.url)?.media.artwork?.url || trackArtwork(top);
    const list = tracks(artist);
    if (cover && list.length) list[0].cover = displayUrl(cover, 320, 2);
    return list;
}

async function browse(request: string) {
    if (request.startsWith('search:')) {
        const hits = await api.search(request.slice(7), {types: 'track', limit: 24});
        const list = hits.data.length ? (await api.resolveTracks(hits.data.map(hit => hit.id))).data : [];
        return {latest: tracks(list)};
    }
    if (request.startsWith('library:')) {
        const did = request.slice(8);
        const [likes, artist] = await Promise.all([api.actorLikes(did,{limit:50}), api.artist(did).catch(() => null)]);
        return {latest: tracks(likes.data), handle: artist?.handle};
    }
    const [latest, chart, featured] = await Promise.all([
        api.tracks({limit: 24}),
        api.chart('month', 10).then(page => page.data.map(row => row.track), () => []),
        api.chart('all_time', 24, undefined, {excludeAiArtists:true}).then(page => page.data.map(row => row.track), () => [])
    ]);
    return {latest: tracks(latest.data), chart: tracks(chart), featured: spotlight(featured.filter(visible), Date.now())};
}

async function stream(id: string): Promise<string> {
    const {availability} = await api.playback(id);
    const url = availability.delivery?.url;
    if (availability.status !== 'available' || !url?.startsWith('https://')) {
        throw new Error('track unavailable');
    }
    return url;
}

if (import.meta.main) {
    const id = process.argv[2];
    console.log(JSON.stringify(id?.startsWith('page:') ? await browse(id.slice(5)) : id ? await stream(id) : tracks((await api.tracks({limit:24})).data)));
}
