# pds.plyr.fm skin

the look of pds.plyr.fm's web pages (homepage, sign-in, account, signup, stats),
published as a `dev.zat.skin` record from the plyr.fm account
(`at://did:plc:vs3hnzq2daqbszxlysywzy54/dev.zat.skin/plyr`) and worn by
pds.plyr.fm through `ZDS_WEB_SKIN` in `../fly.toml`. contract and rules:
https://tangled.org/zat.dev/zds/blob/main/docs/skins.md

this folder is the source of truth: change it here, merge, then publish.

preview locally: run a zds with `ZDS_WEB_SKIN=./infrastructure/pds/skin`.

publish a change (pds.plyr.fm picks it up within ten minutes, no redeploy).
the password is the plyr.fm app password in the secrets store
(`atproto.plyr_fm.publishing-app-password`):

    ZDS_SKIN_PASSWORD=... <zds>/tools/skin-publish.py infrastructure/pds/skin \
        --pds https://pds.plyr.fm --identifier plyr.fm --rkey plyr --name plyr.fm

check it landed: the server logs `web skin installed` with the new cid, and
`curl -s https://pds.plyr.fm/ | grep` finds the new css.

the skin is CSS only, so the `at://` value stays unpinned. a `skin.js` would
only run with the record pinned to its cid, which means a `fly.toml` change
and a deploy for every publish.

keep every text field at 16px or larger (`signup.css` sets it): iOS Safari
zooms into anything smaller.
