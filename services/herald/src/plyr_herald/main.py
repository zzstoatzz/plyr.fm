"""`python -m plyr_herald decisions|digest|queue|rules-daily|uploads [--dry-run]`.

decisions: posts every publishable moderation log entry since the last run,
stopping at the first post that fails so nothing is passed over.
digest: once a day, after the local posting hour, posts the new uploads if
there are any. Runs every few minutes are safe: a day's digest is posted once.
queue: messages the moderators about reports and flags since the last run.
rules-daily: once a day, after the local hour, one line on what the written
rules closed since the last one, if they closed anything.
uploads: messages the moderators the tracks uploaded since the last run.
"""

import argparse
import os
import sys
from datetime import UTC, datetime
from typing import Any
from zoneinfo import ZoneInfo

import httpx
import psycopg

from . import card, decisions, digest, profile, queue, uploads
from .bsky import Bluesky, DryRun, Messenger, Poster
from .store import UPLOADS_CURSOR, Ref, Store
from .text import Segment

MODERATION_DID = 'did:plc:xnk7t5cvnnvzkmbf7wpss527'
# who hears about new queue entries; keep in step with MODERATION_OPERATOR_DIDS
# in services/api/fly.canary.toml
MODERATOR_DIDS = 'did:plc:xbtmt2zjwlrfegqvch7fboei'
QUEUE_CURSOR = 'queue'
RULES_CURSOR = 'rules_told'
# the local day (yyyymmdd) the rules line last went out
RULES_DAY = 'rules_told_day'
USER_AGENT = 'plyr.fm-herald/0.1 (+https://plyr.fm)'


def env(name: str, default: str | None = None) -> str:
    value = os.environ.get(name, default)
    if value is None:
        raise SystemExit(f'{name} is not set')
    return value


def publish_decisions(store: Store, poster: Poster, site: str) -> int:
    posted = 0
    position = store.cursor()
    while True:
        events = store.events_after(position)
        if not events:
            break
        for event in events:
            earlier = store.latest_post('decision', event.subject_uri)
            kind = store.list_kind(event.subject_uri) if '/fm.plyr.list/' in event.subject_uri else None
            post = decisions.render(event, decisions.subject_of(event, site, kind), earlier is not None)
            if post:
                ref = poster.post(post.segments, reply_to=earlier)
                store.record_post('decision', event.subject_uri, ref, event_id=event.id)
                posted += 1
            store.advance(event.id)
            store.commit()
            position = event.id
    return posted


def notify_queue(store: Store, messenger: Messenger, site: str, moderators: list[str]) -> int:
    """Messages each moderator about reports and flags since the last run. The
    cursor moves only after every moderator got the message, so a failed send
    is retried next run (a moderator may then hear about it twice)."""
    position = store.cursor(QUEUE_CURSOR)
    total = 0
    while True:
        events = store.queue_entries_after(position)
        if not events:
            return total
        waiting = [entry for entry in events if entry.waiting]
        message = queue.render(waiting, site)
        if message is not None:
            for did in moderators:
                messenger.message(did, message)
        position = events[-1].id
        store.advance(position, QUEUE_CURSOR)
        store.commit()
        total += len(waiting)


def notify_uploads(store: Store, messenger: Messenger, site: str, moderators: list[str]) -> int:
    """Messages each moderator the tracks uploaded since the last run. Like the
    queue's, the cursor moves only once every moderator got the message."""
    new = store.uploads_after(store.uploads_cursor())
    message = uploads.render(new, site)
    if message is None:
        return 0
    for did in moderators:
        messenger.message(did, message)
    store.advance(new[-1].seen_at_us, UPLOADS_CURSOR)
    store.commit()
    return len(new)


def tell_rules_daily(
    store: Store, messenger: Messenger, site: str, moderators: list[str], now: datetime, zone: ZoneInfo, hour: int
) -> bool:
    # read first, so the first run marks where the count starts even before the hour
    told = store.cursor(RULES_CURSOR)
    local = now.astimezone(zone)
    today = int(local.strftime('%Y%m%d'))
    if local.hour < hour or store.cursor(RULES_DAY) >= today:
        return False
    closed, newest = store.rule_closings_after(told)
    message = queue.rules_line(closed, store.waiting_count(), site)
    if message is not None:
        for did in moderators:
            messenger.message(did, message)
    store.advance(newest, RULES_CURSOR)
    store.advance(today, RULES_DAY)
    store.commit()
    return message is not None


class Appview:
    def __init__(self, base: str) -> None:
        self.http = httpx.Client(base_url=base, headers={'user-agent': USER_AGENT}, timeout=20)

    def get(self, method: str, **params: Any) -> dict[str, Any]:
        response = self.http.get(f'/xrpc/fm.plyr.unspecced.{method}', params={k: v for k, v in params.items() if v})
        response.raise_for_status()
        return response.json()

    def newest(self, method: str, since: datetime, pages: int = 10, **params: Any) -> list[dict[str, Any]]:
        """Newest first, until an item is older than `since`."""
        found: list[dict[str, Any]] = []
        cursor = None
        for _ in range(pages):
            page = self.get(method, limit=50, cursor=cursor, **params)
            items = page.get('data') or []
            found += items
            cursor = page.get('next_cursor')
            oldest = (items[-1].get('metadata') or {}).get('created_at') if items else None
            if not cursor or not oldest or digest._parse(oldest) < since:
                break
        return found


def fetch_bytes(url: str) -> bytes | None:
    try:
        response = httpx.get(url, headers={'user-agent': USER_AGENT}, timeout=20, follow_redirects=True)
        response.raise_for_status()
        return response.content if len(response.content) < 25_000_000 else None
    except httpx.HTTPError:
        return None


def build_digest(store: Store, appview: Appview, site: str, now: datetime, zone: ZoneInfo) -> digest.Digest:
    since = now - digest.LOOKBACK
    tracks = [t for t in appview.newest('listTracks', since) if digest.listable_track(t, since)]
    artists = list(dict.fromkeys(t['artist']['did'] for t in tracks))
    lists = [p for p in appview.newest('listPlaylists', since) if digest.listable_list(p, since)]
    for did in artists:
        lists += [
            a for a in appview.newest('listAlbums', since, pages=1, artistDid=did) if digest.listable_list(a, since)
        ]
    already = store.listed([t['record']['uri'] for t in tracks] + [p['record']['uri'] for p in lists])
    day = now.astimezone(zone).date().isoformat()
    # oldest first, the order they were uploaded in
    track_items = tuple(digest.track_item(t, site) for t in reversed(tracks) if t['record']['uri'] not in already)
    list_items = tuple(digest.list_item(p, site) for p in reversed(lists) if p['record']['uri'] not in already)
    return digest.Digest(day=day, tracks=track_items, lists=list_items)


def publish_digest(
    store: Store,
    poster: Poster,
    appview: Appview,
    site: str,
    now: datetime,
    zone: ZoneInfo,
    hour: int,
    force: bool = False,
) -> bool:
    finish_digest_threads(store, poster)
    local = now.astimezone(zone)
    day = local.date().isoformat()
    if not force and (local.hour < hour or store.digest_posted(day)):
        return False
    today = build_digest(store, appview, site, now, zone)
    if not today.tracks and not today.lists:
        return False
    date_label = f'{local:%a} · {local:%b} {local.day}'.lower()
    image = card.render(today.tracks, date_label, len(today.tracks), fetch_bytes) if today.tracks else None
    attached = (image, digest.alt_text(today, date_label), (card.WIDTH, card.HEIGHT)) if image else None
    root = poster.post(digest.root_text(today), image=attached)
    thread = digest.replies(today)
    # the root, what it lists and the thread it promises go in together, so a
    # failed reply is posted by the next run rather than lost
    store.record_post('digest', day, root)
    store.mark_listed([item.uri for item in today.tracks + today.lists], day)
    store.queue_replies(day, thread)
    store.commit()
    _post_replies(store, poster, day, root, list(enumerate(thread)))
    return True


def finish_digest_threads(store: Store, poster: Poster) -> None:
    pending: dict[str, list[tuple[int, list[Segment]]]] = {}
    for day, position, segments in store.unposted_replies():
        pending.setdefault(day, []).append((position, segments))
    for day, replies in pending.items():
        parent = store.latest_post('digest_reply', day) or store.latest_post('digest', day)
        if parent:
            _post_replies(store, poster, day, parent, replies)


def _post_replies(
    store: Store, poster: Poster, day: str, parent: Ref, replies: list[tuple[int, list[Segment]]]
) -> None:
    for position, segments in replies:
        parent = poster.post(segments, reply_to=parent)
        store.record_post('digest_reply', day, parent)
        store.reply_posted(day, position)
        store.commit()


class SignInWhenNeeded:
    """Signs in on the first post, so a run with nothing to say makes no
    session: the app password's account allows only so many sign-ins a day."""

    def __init__(self, handle: str, password: str, did: str) -> None:
        self.credentials = (handle, password, did)
        self.account: Bluesky | None = None

    def post(self, segments, reply_to=None, image=None) -> Ref:
        if self.account is None:
            self.account = Bluesky(*self.credentials)
        return self.account.post(segments, reply_to=reply_to, image=image)

    def message(self, recipient_did: str, segments: list[Segment]) -> None:
        if self.account is None:
            self.account = Bluesky(*self.credentials)
        self.account.message(recipient_did, segments)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog='plyr_herald')
    parser.add_argument(
        'job', choices=['decisions', 'digest', 'queue', 'rules-daily', 'uploads', 'profile', 'redeclare']
    )
    parser.add_argument('--dry-run', action='store_true', help='print posts instead of posting; nothing is recorded')
    parser.add_argument('--now', help='digest: pretend it is this ISO time (with --dry-run)')
    args = parser.parse_args(argv)

    site = env('HERALD_SITE_URL', 'https://plyr.fm').rstrip('/')
    if args.job == 'redeclare':
        did = env('HERALD_DID', MODERATION_DID)
        account = Bluesky(env('HERALD_HANDLE'), env('HERALD_APP_PASSWORD'), did)
        profile.redeclare(account.client, did, pause=float(env('HERALD_REDECLARE_PAUSE', '300')))
        print('labeler declaration taken down and put back')
        return
    if args.job == 'profile':
        if args.dry_run:
            for name, picture in (('avatar.png', profile.avatar()), ('banner.png', profile.banner())):
                with open(name, 'wb') as out:
                    out.write(picture)
            print(profile.DESCRIPTION, '', ''.join(s.text for s in profile.PINNED), sep='\n')
            return
        did = env('HERALD_DID', MODERATION_DID)
        account = Bluesky(env('HERALD_HANDLE'), env('HERALD_APP_PASSWORD'), did)
        changed = profile.sync(account.client, did, account)
        print('changed: ' + ', '.join(changed) if changed else 'profile already up to date')
        return
    with psycopg.connect(env('DATABASE_URL')) as conn:
        store = Store(conn, dry_run=args.dry_run)
        if args.dry_run:
            poster: Poster = DryRun()
        else:
            poster = SignInWhenNeeded(
                env('HERALD_HANDLE'), env('HERALD_APP_PASSWORD'), env('HERALD_DID', MODERATION_DID)
            )
        if args.job == 'decisions':
            count = publish_decisions(store, poster, site)
            print(f'posted {count} decision{"s" if count != 1 else ""}')
        elif args.job in ('queue', 'rules-daily', 'uploads'):
            moderators = [d.strip() for d in env('HERALD_MODERATOR_DIDS', MODERATOR_DIDS).split(',') if d.strip()]
            if args.job == 'queue':
                count = notify_queue(store, poster, site, moderators)
                print(f'told the moderators about {count} new queue entr{"ies" if count != 1 else "y"}')
            elif args.job == 'uploads':
                count = notify_uploads(store, poster, site, moderators)
                print(f'told the moderators about {count} new upload{"s" if count != 1 else ""}')
            else:
                zone = ZoneInfo(env('HERALD_TIMEZONE', 'America/Chicago'))
                hour = int(env('HERALD_RULES_HOUR', '9'))
                sent = tell_rules_daily(store, poster, site, moderators, datetime.now(UTC), zone, hour)
                print('told the moderators what the rules closed' if sent else 'no rules line due')
        else:
            zone = ZoneInfo(env('HERALD_TIMEZONE', 'America/Chicago'))
            now = datetime.fromisoformat(args.now) if args.now else datetime.now(UTC)
            appview = Appview(env('HERALD_APPVIEW_URL', 'https://api.plyr.fm'))
            done = publish_digest(
                store, poster, appview, site, now, zone, int(env('HERALD_DIGEST_HOUR', '18')), force=args.dry_run
            )
            print('posted the digest' if done else 'no digest due')


if __name__ == '__main__':
    sys.exit(main())
