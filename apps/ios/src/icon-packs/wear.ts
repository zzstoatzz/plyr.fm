import { wardrobe } from '@plyr/next-core/icon-pack-wearing';
import { localPack } from './local-packs';
import { paint } from './paint';
import { keepWorn, wornPack } from './worn';

export const { wear, wearLocal, takeOff } = wardrobe({ worn: wornPack, keep: keepWorn, paint, localPack });
