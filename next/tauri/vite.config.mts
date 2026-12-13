import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import web from '../web/vite.config';

const fromWeb = createRequire(new URL('../web/package.json', import.meta.url));

export default {
    ...web,
    resolve: {
        alias: {
            '@atproto/oauth-client-browser': fileURLToPath(new URL('./src/oauth.ts', import.meta.url)),
            '@plyr/next-core/oauth-metadata': fromWeb.resolve('@plyr/next-core/oauth-metadata'),
            'desktop-browser-sdk': fromWeb.resolve('@atproto/oauth-client-browser')
        }
    }
};
