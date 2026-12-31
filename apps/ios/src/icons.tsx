import type { ComponentType } from 'react';
import type { IconProps as PhosphorProps, IconWeight } from 'phosphor-react-native';
import Svg, { Path } from 'react-native-svg';
import type { SwappableIcon } from '@plyr/next-core/icons';
import { Doodle } from './icon-packs/Doodle';
import { useWornIcon } from './icon-packs/worn';
import { ArrowClockwiseIcon } from 'phosphor-react-native/src/icons/ArrowClockwise';
import { ArrowDownIcon } from 'phosphor-react-native/src/icons/ArrowDown';
import { ArrowLeftIcon } from 'phosphor-react-native/src/icons/ArrowLeft';
import { ArrowRightIcon } from 'phosphor-react-native/src/icons/ArrowRight';
import { ArrowUpIcon } from 'phosphor-react-native/src/icons/ArrowUp';
import { ArrowsClockwiseIcon } from 'phosphor-react-native/src/icons/ArrowsClockwise';
import { ArrowsDownUpIcon } from 'phosphor-react-native/src/icons/ArrowsDownUp';
import { ArrowSquareOutIcon } from 'phosphor-react-native/src/icons/ArrowSquareOut';
import { TagIcon } from 'phosphor-react-native/src/icons/Tag';
import { BooksIcon } from 'phosphor-react-native/src/icons/Books';
import { CameraIcon } from 'phosphor-react-native/src/icons/Camera';
import { CaretDownIcon } from 'phosphor-react-native/src/icons/CaretDown';
import { CaretLeftIcon } from 'phosphor-react-native/src/icons/CaretLeft';
import { CaretRightIcon } from 'phosphor-react-native/src/icons/CaretRight';
import { CaretUpIcon } from 'phosphor-react-native/src/icons/CaretUp';
import { PlugsIcon } from 'phosphor-react-native/src/icons/Plugs';
import { ChartBarIcon } from 'phosphor-react-native/src/icons/ChartBar';
import { ChatCircleIcon } from 'phosphor-react-native/src/icons/ChatCircle';
import { CheckIcon } from 'phosphor-react-native/src/icons/Check';
import { ClockIcon } from 'phosphor-react-native/src/icons/Clock';
import { CompassIcon } from 'phosphor-react-native/src/icons/Compass';
import { CornersOutIcon } from 'phosphor-react-native/src/icons/CornersOut';
import { CurrencyCircleDollarIcon } from 'phosphor-react-native/src/icons/CurrencyCircleDollar';
import { DiscIcon } from 'phosphor-react-native/src/icons/Disc';
import { DotsSixIcon } from 'phosphor-react-native/src/icons/DotsSix';
import { DotsThreeIcon } from 'phosphor-react-native/src/icons/DotsThree';
import { DownloadSimpleIcon } from 'phosphor-react-native/src/icons/DownloadSimple';
import { FileAudioIcon } from 'phosphor-react-native/src/icons/FileAudio';
import { GlobeIcon } from 'phosphor-react-native/src/icons/Globe';
import { GlobeHemisphereWestIcon } from 'phosphor-react-native/src/icons/GlobeHemisphereWest';
import { GearSixIcon } from 'phosphor-react-native/src/icons/GearSix';
import { GraphIcon } from 'phosphor-react-native/src/icons/Graph';
import { HeadphonesIcon } from 'phosphor-react-native/src/icons/Headphones';
import { HeartIcon } from 'phosphor-react-native/src/icons/Heart';
import { HouseIcon } from 'phosphor-react-native/src/icons/House';
import { ImageSquareIcon } from 'phosphor-react-native/src/icons/ImageSquare';
import { InfinityIcon } from 'phosphor-react-native/src/icons/Infinity';
import { InfoIcon } from 'phosphor-react-native/src/icons/Info';
import { CloudArrowUpIcon } from 'phosphor-react-native/src/icons/CloudArrowUp';
import { ListPlusIcon } from 'phosphor-react-native/src/icons/ListPlus';
import { MinusIcon } from 'phosphor-react-native/src/icons/Minus';
import { PlusIcon } from 'phosphor-react-native/src/icons/Plus';
import { LinkSimpleIcon } from 'phosphor-react-native/src/icons/LinkSimple';
import { LockIcon } from 'phosphor-react-native/src/icons/Lock';
import { MagnifyingGlassIcon } from 'phosphor-react-native/src/icons/MagnifyingGlass';
import { MusicNoteIcon } from 'phosphor-react-native/src/icons/MusicNote';
import { PaletteIcon } from 'phosphor-react-native/src/icons/Palette';
import { PencilSimpleIcon } from 'phosphor-react-native/src/icons/PencilSimple';
import { PauseIcon } from 'phosphor-react-native/src/icons/Pause';
import { PlayIcon } from 'phosphor-react-native/src/icons/Play';
import { PlaylistIcon } from 'phosphor-react-native/src/icons/Playlist';
import { PlusCircleIcon } from 'phosphor-react-native/src/icons/PlusCircle';
import { QueueIcon } from 'phosphor-react-native/src/icons/Queue';
import { RadioIcon } from 'phosphor-react-native/src/icons/Radio';
import { RepeatIcon } from 'phosphor-react-native/src/icons/Repeat';
import { RepeatOnceIcon } from 'phosphor-react-native/src/icons/RepeatOnce';
import { ShareNetworkIcon } from 'phosphor-react-native/src/icons/ShareNetwork';
import { SkipForwardIcon } from 'phosphor-react-native/src/icons/SkipForward';
import { ShuffleIcon } from 'phosphor-react-native/src/icons/Shuffle';
import { SignInIcon } from 'phosphor-react-native/src/icons/SignIn';
import { SignOutIcon } from 'phosphor-react-native/src/icons/SignOut';
import { SpeakerHighIcon } from 'phosphor-react-native/src/icons/SpeakerHigh';
import { DeviceMobileIcon } from 'phosphor-react-native/src/icons/DeviceMobile';
import { DevicesIcon } from 'phosphor-react-native/src/icons/Devices';
import { LaptopIcon } from 'phosphor-react-native/src/icons/Laptop';
import { SpeakerXIcon } from 'phosphor-react-native/src/icons/SpeakerX';
import { TrashIcon } from 'phosphor-react-native/src/icons/Trash';
import { FlagIcon } from 'phosphor-react-native/src/icons/Flag';
import { ProhibitIcon } from 'phosphor-react-native/src/icons/Prohibit';
import { UploadSimpleIcon } from 'phosphor-react-native/src/icons/UploadSimple';
import { UserCircleIcon } from 'phosphor-react-native/src/icons/UserCircle';
import { UsersIcon } from 'phosphor-react-native/src/icons/Users';
import { WarningIcon } from 'phosphor-react-native/src/icons/Warning';
import { WaveformIcon } from 'phosphor-react-native/src/icons/Waveform';
import { XIcon } from 'phosphor-react-native/src/icons/X';
import { MoonIcon } from 'phosphor-react-native/src/icons/Moon';
import { TimerIcon } from 'phosphor-react-native/src/icons/Timer';

/** Lucide-shaped props: a filled `fill` draws the solid weight and a heavy `strokeWidth` the bold one, so active states read at a glance. */
export interface IconProps { size?: number; color?: string; fill?: string; strokeWidth?: number; weight?: IconWeight; style?: PhosphorProps['style']; /** a button that can be on or off, and isn't on: an icon pack's drawing loses its color */ off?: boolean; /** sits on an accent button with words: a pack's drawing is one color there */ flat?: boolean }
export type Icon = ComponentType<IconProps>;

/** `job` is what the icon stands for when an icon pack may draw it, `filled` its job in the solid weight. Under 17 points a drawing is mud, so plyr.fm's icon stays. */
function icon(Base: ComponentType<PhosphorProps>, job?: SwappableIcon, filled = job): Icon {
  return function PlyrIcon({ size = 24, color, fill, strokeWidth, weight, style, off, flat }: IconProps) {
    const chosen = weight ?? (fill && fill !== 'none' && fill !== 'transparent' ? 'fill' : (strokeWidth ?? 2) >= 2.3 ? 'bold' : 'regular');
    const drawing = useWornIcon(size < 17 ? undefined : chosen === 'fill' ? filled : job);
    return drawing ? <Doodle icon={drawing} size={size} color={color} off={off} flat={flat} lean={job === 'play'} style={style} /> : <Base size={size} color={color} weight={chosen} style={style} />;
  };
}

export const ArrowClockwise = icon(ArrowClockwiseIcon, 'refresh');
export const ArrowDown = icon(ArrowDownIcon);
export const ArrowLeft = icon(ArrowLeftIcon);
export const ArrowRight = icon(ArrowRightIcon);
export const ArrowUp = icon(ArrowUpIcon);
export const ArrowsClockwise = icon(ArrowsClockwiseIcon, 'refresh');
export const ArrowsDownUp = icon(ArrowsDownUpIcon);
export const ArrowSquareOut = icon(ArrowSquareOutIcon);
export const Tag = icon(TagIcon);
export const Books = icon(BooksIcon, 'library');
export const CaretDown = icon(CaretDownIcon);
export const CaretLeft = icon(CaretLeftIcon);
export const CaretRight = icon(CaretRightIcon);
export const CaretUp = icon(CaretUpIcon);
export const Plugs = icon(PlugsIcon);
export const ChartBar = icon(ChartBarIcon, 'stats');
export const ChatCircle = icon(ChatCircleIcon, 'comment');
export const Check = icon(CheckIcon, 'done');
export const Clock = icon(ClockIcon);
export const Compass = icon(CompassIcon);
export const CornersOut = icon(CornersOutIcon);
export const CurrencyCircleDollar = icon(CurrencyCircleDollarIcon);
export const Disc = icon(DiscIcon);
export const DotsSix = icon(DotsSixIcon);
export const DotsThree = icon(DotsThreeIcon, 'more');
export const DownloadSimple = icon(DownloadSimpleIcon, 'download');
export const FileAudio = icon(FileAudioIcon);
export const GearSix = icon(GearSixIcon, 'settings');
export const Globe = icon(GlobeIcon);
export const GlobeHemisphereWest = icon(GlobeHemisphereWestIcon, 'atlas');
export const Graph = icon(GraphIcon);
export const Headphones = icon(HeadphonesIcon);
export const Heart = icon(HeartIcon, 'like', 'liked');
export const House = icon(HouseIcon, 'home');
export const ImageSquare = icon(ImageSquareIcon);
export const Camera = icon(CameraIcon);
export const InfinityLoop = icon(InfinityIcon);
export const Info = icon(InfoIcon);
export const CloudArrowUp = icon(CloudArrowUpIcon);
export const ListPlus = icon(ListPlusIcon, 'add_to_queue');
export const LinkSimple = icon(LinkSimpleIcon);
export const Lock = icon(LockIcon);
export const MagnifyingGlass = icon(MagnifyingGlassIcon, 'search');
export const MusicNote = icon(MusicNoteIcon);
export const Palette = icon(PaletteIcon);
export const PencilSimple = icon(PencilSimpleIcon, 'edit');
export const Pause = icon(PauseIcon, 'pause');
export const Play = icon(PlayIcon, 'play');
export const Playlist = icon(PlaylistIcon, 'add_to_playlist');
export const Minus = icon(MinusIcon);
export const Plus = icon(PlusIcon, 'add');
export const PlusCircle = icon(PlusCircleIcon);
export const Queue = icon(QueueIcon, 'add_to_queue');
export const Radio = icon(RadioIcon, 'radio');
export const Repeat = icon(RepeatIcon, 'repeat');
export const RepeatOnce = icon(RepeatOnceIcon, 'repeat');
export const ShareNetwork = icon(ShareNetworkIcon, 'share');
export const Shuffle = icon(ShuffleIcon, 'shuffle');
export const SkipForward = icon(SkipForwardIcon, 'next');
export const SignIn = icon(SignInIcon);
export const SignOut = icon(SignOutIcon);
export const SpeakerHigh = icon(SpeakerHighIcon, 'volume');
export const DeviceMobile = icon(DeviceMobileIcon);
export const Devices = icon(DevicesIcon, 'devices');
export const Laptop = icon(LaptopIcon);
export const SpeakerX = icon(SpeakerXIcon, 'muted');
export const Trash = icon(TrashIcon);
export const Flag = icon(FlagIcon);
export const Prohibit = icon(ProhibitIcon);
export const UploadSimple = icon(UploadSimpleIcon, 'upload');
export const UserCircle = icon(UserCircleIcon);
export const Users = icon(UsersIcon);
export const Warning = icon(WarningIcon);
export const Waveform = icon(WaveformIcon);
export const X = icon(XIcon, 'close');
export const Moon = icon(MoonIcon);
export const Timer = icon(TimerIcon);

// the same pictures doing another job. Packs never draw the ones for removing, selling or support.
export const Remove = icon(XIcon);
export const Supporter = icon(HeartIcon);
export const Docs = icon(BooksIcon);
export const UploadTab = icon(PlusCircleIcon, 'upload');
export const UpNext = icon(PlaylistIcon, 'queue');

/** plyr.fm's own loose @, for a track's mentions in other apps; the web's `at` */
export function At({ size = 24, color }: IconProps) {
  return <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <Path d="M15.7 8.6c-1-1.2-2.6-1.7-4.2-1.2-2.3.7-3.6 3-3 5.2.6 2.1 2.7 3.2 4.5 2.5 1.7-.7 2.5-2.5 2.7-6.5-.3 3.3-.2 6.1 1.9 6.3 2.3.2 3.7-2.5 3.3-5.3C20.3 5.5 16.7 2.8 12.3 2.9 7 3 3 7 3 12.1c0 5.1 3.9 9 9 9 1.9 0 3.6-.5 5.1-1.4" />
  </Svg>;
}

/** people with a plus, for starting a jam; the web's `users_plus` */
export function UsersPlus({ size = 24, color }: IconProps) {
  return <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <Path d="M7.5 12.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM1.5 20.5c0-3.5 2.6-5.2 6-5.2s6 1.7 6 5.2M13 5.8a3.5 3.5 0 0 1 0 6.4M16 15.8c1.3.8 2 2.2 2 4.7M20 4v6M17 7h6" />
  </Svg>;
}
