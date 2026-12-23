import { useCallback } from 'react';
import { Linking, Text } from 'react-native';
import { mentionParts } from '@plyr/next-core/track-mentions';
import { api } from './api-client';
import { useAppearance } from './appearance';
import { useResource } from './CatalogPieces';
import { toast } from './toast';

/** "129 plays on teal.fm · 2 posts on bsky.app": other apps' records that point at the track. */
export function TrackMentions({ id }: { id: string }) {
  const theme = useAppearance();
  const load = useCallback(() => api.trackMentions(id), [id]);
  const parts = mentionParts(useResource(load).data ?? []);
  if (!parts.length) return null;
  const size = { fontFamily: theme.fontFamily, fontSize: 13 * theme.scale, lineHeight: 20 * theme.scale };
  return <Text style={{ ...size, color: theme.faint, textAlign: 'center', fontVariant: ['tabular-nums'] }}>
    {parts.map((part, index) => {
      const open = () => void Linking.openURL(part.href).catch(() => toast.error('couldn’t open that link'));
      const link = { accessibilityRole: 'link', onPress: open } as const;
      return <Text key={part.domain + part.label}>
        {index ? '  ·  ' : ''}<Text {...(part.direct ? link : {})}>{part.label} on <Text style={{ color: theme.muted }} {...(part.direct ? {} : link)}>{part.domain}</Text></Text>
      </Text>;
    })}
  </Text>;
}
