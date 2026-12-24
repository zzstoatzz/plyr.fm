import { wardrobe } from '@plyr/next-core/icon-pack-wearing';
import { localPack } from '$lib/storage/icon-pack-storage';
import { paint } from './paint';
import { keepWorn, wornPack } from './worn.svelte';

export const { wear, wearLocal, takeOff } = wardrobe({ worn: wornPack, keep: keepWorn, paint, localPack });
