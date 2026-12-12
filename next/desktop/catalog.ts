import { createApi, type Track } from '@plyr/next-core/api';
import { displayUrl, trackArtwork } from '@plyr/next-core/artwork';

const api = createApi(process.env.PUBLIC_API_URL || 'https://api.next.plyr.fm', () => '',
    process.env.PUBLIC_NSID_PREFIX || undefined);

export function visible(track: Track): boolean {
    const labels = track.moderation;
    return track.access.visibility === 'public' && !track.access.gate &&
        !labels?.self_labels.length && !labels?.operator_labels.length;
}

async function catalog() {
    const page = await api.tracks({limit: 24});
    return page.data.filter(visible).map(track => {
        const cover = trackArtwork(track);
        return {
            id: track.id,
            title: track.metadata.title.trim() || 'untitled',
            artist: track.metadata.artist_name || track.artist.profile.display_name || track.artist.profile.handle,
            duration: track.metadata.duration_seconds,
            cover: cover && displayUrl(cover, 260, 2)
        };
    });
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
    console.log(JSON.stringify(id ? await stream(id) : await catalog()));
}
