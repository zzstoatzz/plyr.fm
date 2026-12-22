# pds.plyr.fm skin

the look of pds.plyr.fm's web pages (homepage, sign-in, account, signup, stats),
published as a `dev.zat.skin` record from the plyr.fm account and worn by
pds.plyr.fm through `ZDS_WEB_SKIN` in `../fly.toml`. contract and rules:
https://tangled.org/zat.dev/zds/blob/main/docs/skins.md

preview locally: run a zds with `ZDS_WEB_SKIN=./services/infrastructure/pds/skin`.

publish a CSS or favicon change with a plyr.fm app password (pds.plyr.fm picks
it up within ten minutes, no redeploy):

    ZDS_SKIN_PASSWORD=... <zds>/tools/skin-publish.py services/infrastructure/pds/skin \
        --pds https://pds.plyr.fm --identifier plyr.fm --rkey plyr --name plyr.fm

a `script.js` runs only when `ZDS_WEB_SKIN_CID` in `../fly.toml` pins the
record's CID. a pinned skin stops following new publishes, so each change then
needs a new pin and a deploy.
