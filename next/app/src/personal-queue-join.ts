import { Platform } from 'react-native';
import { createQueueAdmission } from '@plyr/next-core/personal-queue-join';
import * as config from './auth-config';
import { coordinatorHeaders } from './coordinator-origin';

// the app names itself by the device it runs on, in the "play on" list of every other open plyr.fm
export const joinPersonalQueue = createQueueAdmission(config, coordinatorHeaders, Platform.OS === 'ios' ? Platform.isPad ? 'iPad' : 'iPhone' : 'Android');
