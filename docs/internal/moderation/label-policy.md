# label policy

What plyr.fm does with moderation labels, and who decides.

## a label and what we do about it are separate

A label is a signed, public statement. Any app can read ours through
`com.atproto.label.queryLabels` and `subscribeLabels` and make up its own mind.
What plyr.fm hides is our own hosting policy, keyed off the label.

## tracks

| | `copyright-violation` | `sexual`, `porn` |
|---|---|---|
| says | someone claims this infringes | this is adult audio |
| who decides | us | the listener |
| feeds, search, charts, radio | hidden | hidden |
| artist page, albums, playlists | hidden | shown |
| its own page and playback | off | work |
| someone else's likes | hidden | hidden, unless it's your track |

Copyright is a hosting duty: we serve the bytes, so no listener setting answers
it. Hiding a track is reversible, and takedown stays a deliberate human step,
because a fingerprint match also fits a cover, a remix or a licensed mix.

Adult audio is a display choice. An artist's page shows everything the artist
published, so its counts and albums agree with each other.

Either label can come from the artist (a self-label on the record) or from us.

## a moderator's decision

- **allow** keeps a copyright-labelled track up. It says "the label may be right
  and we are allowing it", which is different from withdrawing the label.
- **exclude** keeps something out of feeds, search, charts and radio without a
  label. See [the log](../../../backend/docs/moderation.md) for how it applies
  to a track's own page.

## accounts: `ai`

For accounts that publish AI-generated audio without tagging it. A person
applies it, never a rule. Every track from the account is then treated as tagged
`ai`: left out of the latest feed and suggestions unless the listener unhides
`ai`, and on radio only the slop station plays it. Its artist page still lists
everything and says the account is labelled. Nothing is written to the account's
own records.

## rules for changing this

- No label without acting on it. The January 2026 legal review was clear that a
  public label is knowledge, and knowledge needs action. In July 2026 ten labels
  we had never acted on were retracted for that reason
  ([worklist](copyright-worklist-2026-07-25.md)).
- Automatic checks may flag. They never label.
- Filter in SQL, before the page limit, so cursors stay right. The one shared
  filter for track reads is in
  `backend/src/internal/index/postgres_composed_track_store.zig`.
- When testing, look as someone who isn't the owner: owners see more.
- Any notice to uploaders goes out for new events only, never for a backlog.
