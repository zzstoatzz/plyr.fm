import { PlainError } from '@plyr/next-core/plain-error';
import type { Track } from '@plyr/next-core/api';
import { collectionArtwork, trackArtwork } from '@plyr/next-core/artwork';
import { resolve } from '$app/paths';
import { isOpen } from '@plyr/next-core/access/policy';
import { api } from '$lib/api';

const adult = (track: Track) => [track.moderation?.self_labels, track.moderation?.operator_labels]
  .some(labels => labels?.some(label => label === 'sexual' || label === 'porn'));

/** plays for anyone with the link, so unlisted tracks do too */
export function canEmbed(track: Track) {
  return isOpen(track) && !adult(track);
}

/** listed for everyone, playing only for some: its embed says so and shows the way in */
export function closedEmbed(track: Track) {
  return !!track.access.space_uri && !adult(track);
}

interface EmbedCatalog {
  kind: 'album' | 'playlist' | 'artist';
  title: string;
  /** the full page on plyr.fm */
  href: string;
  subtitle?: string;
  artwork?: string | null;
  tracks: Track[];
}

export async function catalogEmbed(kind: 'album' | 'playlist' | 'artist', id: string): Promise<EmbedCatalog> {
  if (kind === 'artist') {
    const artist = await api.artist(id);
    const page = await api.tracks({ artist_did: artist.did, limit: 10 });
    return { kind, title: artist.display_name || artist.handle, href: resolve('/(app)/u/[actor]', { actor: artist.handle || artist.did }), artwork: artist.avatar_url, tracks: page.data };
  }
  // `did|rkey` is an only-you playlist: it has no embed, and the appview never hears of it
  if (id.includes('|')) throw new PlainError("we couldn't find that playlist");
  const list = await (kind === 'album' ? api.album(id) : api.playlist(id));
  return {
    kind,
    title: list.metadata.name || kind,
    href: kind === 'album' ? resolve('/(app)/album/[id]', { id: list.id }) : resolve('/(app)/playlist/[id]', { id: list.id }),
    subtitle: list.owner.profile?.display_name,
    artwork: collectionArtwork(list),
    tracks: list.members.flatMap(member => member.track ? [member.track] : [])
  };
}

export function embedArtwork(track: Track) {
  return canEmbed(track) || closedEmbed(track) ? trackArtwork(track) : undefined;
}
