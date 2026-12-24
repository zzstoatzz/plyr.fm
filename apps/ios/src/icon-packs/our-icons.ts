import type { SwappableIcon } from '@plyr/next-core/icons';
import * as icons from '../icons';
import { NextGlyph, PauseGlyph, PlayGlyph, PreviousGlyph, type Glyph } from '../PlayerGlyph';

/** plyr.fm's icon for each one a pack can draw. Show them inside `OurIcons`, or they wear the pack too. */
export const OUR_ICONS: Record<SwappableIcon, Glyph> = {
  home: icons.House, search: icons.MagnifyingGlass, library: icons.Books, upload: icons.UploadSimple, radio: icons.Radio, atlas: icons.GlobeHemisphereWest, stats: icons.ChartBar, settings: icons.GearSix,
  play: PlayGlyph, pause: PauseGlyph, previous: PreviousGlyph, next: NextGlyph, shuffle: icons.Shuffle, repeat: icons.Repeat, queue: icons.UpNext, volume: icons.SpeakerHigh, muted: icons.SpeakerX, devices: icons.Devices,
  like: icons.Heart, liked: icons.Heart, comment: icons.ChatCircle, share: icons.ShareNetwork, download: icons.DownloadSimple, add_to_queue: icons.ListPlus, add_to_playlist: icons.Playlist, more: icons.DotsThree,
  add: icons.Plus, close: icons.X, done: icons.Check, edit: icons.PencilSimple, refresh: icons.ArrowsClockwise
};
