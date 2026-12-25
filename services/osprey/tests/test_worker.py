"""the worker end to end: indexed tracks in next's Postgres, through Osprey's
RulesSink and plyr's rules, out as review flags in the moderation log."""

import time

from osprey.worker.sinks.sink.output_sink import MultiOutputSink
from osprey.worker.sinks.sink.rules_sink import RulesSink

from plyr_osprey import udfs
from plyr_osprey.budget import PostgresBudget
from plyr_osprey.image_scan import Verdict
from plyr_osprey.store import MAX_ATTEMPTS, SETTLE_US, IndexedCover, Store
from plyr_osprey.tracks import CURSORS, ModerationLogSink, TrackInputStream, Walk
from tests.conftest import MIGRATIONS, TEST_DATABASE_URL
from tests.test_rules import NEXT_AUDIO, played_through

OTHER_AUDIO = 'https://plyr-next-audio.n8-3e9.workers.dev/audio/other.mp3'


def add_track(
    db,
    n: int,
    audio_url: str | None,
    at_us: int,
    deleted: bool = False,
    blob_cid: str | None = None,
    duration: int | None = None,
    created_at_us: int | None | str = 'now',
    rkey: str | None = None,
) -> str:
    """a track as next indexes it; its record was made just now unless created_at_us says otherwise."""
    uri = f'at://did:plc:uploader/fm.plyr.track/{rkey or n}'
    created = time.time_ns() // 1000 if created_at_us == 'now' else created_at_us
    with db.cursor() as cur:
        cur.execute(
            """INSERT INTO plyr_index.track_records
               (record_uri, record_cid, owner_did, collection, title, audio_url, audio_blob_cid, deleted,
                indexed_at_us, duration_seconds, record_created_at_us)
               VALUES (%s, %s, 'did:plc:uploader', 'fm.plyr.track', %s, %s, %s, %s, %s, %s, %s)
               ON CONFLICT (record_uri) DO UPDATE SET indexed_at_us = EXCLUDED.indexed_at_us,
                   audio_url = EXCLUDED.audio_url, record_cid = EXCLUDED.record_cid,
                   audio_blob_cid = EXCLUDED.audio_blob_cid""",
            (uri, f'cid{n}-{at_us}', f'song {n}', audio_url, blob_cid, deleted, at_us, duration, created),
        )
    return uri


def mirror(db, uri: str, blob_cid: str, at_us: int) -> str:
    """the blob mirror's verified copy of a track's blob, as it records one."""
    url = f'https://plyr-next-audio.n8-3e9.workers.dev/audio/{blob_cid}'
    with db.cursor() as cur:
        cur.execute(
            """INSERT INTO plyr_index.track_delivery_origins
               (record_uri, service, record_cid, origin_url, media_type, artifact_cid, verification, observed_at_us)
               SELECT record_uri, 'r2', record_cid, %s, 'audio/mpeg', %s, 'verified_blob_cid', %s
               FROM plyr_index.track_records WHERE record_uri = %s""",
            (url, blob_cid, at_us, uri),
        )
    return url


def drain(engine, start_at_us: int = 0, cursors: tuple[str, ...] = CURSORS) -> None:
    osprey, helpers = engine
    store, walk = Store(TEST_DATABASE_URL, 'fm.plyr.track'), Walk()
    stream = TrackInputStream(
        store, walk, drain_once=True, start_at_us=start_at_us, covers_start_at_us=start_at_us, cursors=cursors
    )
    RulesSink(osprey, stream, MultiOutputSink([ModerationLogSink(store, walk)]), helpers, envoy_check_port=0).run()
    store.close()


def rows(db, sql: str) -> list[tuple]:
    with db.cursor() as cur:
        cur.execute(sql)
        return cur.fetchall()


def test_new_tracks_are_scanned_once_and_flags_open_reviews(db, engine, fingerprinter) -> None:
    with db.cursor() as cur:
        cur.execute("INSERT INTO plyr_index.actor_identities VALUES ('did:plc:uploader', 'uploader.bsky.social', 'Up')")
    flagged = add_track(db, 1, NEXT_AUDIO, 10)
    clean = add_track(db, 2, OTHER_AUDIO, 20)
    # the first plyr.fm's upload, indexed again
    add_track(db, 3, 'https://audio.plyr.fm/x.mp3', 30, created_at_us=1)
    add_track(db, 4, NEXT_AUDIO.replace('abc', 'gone'), 40, deleted=True)
    fingerprinter.by_url[NEXT_AUDIO] = played_through('Beartooth', 5)

    drain(engine)

    assert rows(db, 'SELECT subject_uri, action, actor, reason FROM plyr_moderation.events') == [
        (flagged, 'flagged_by_scan', 'scan:audd', 'Beartooth - Hit (0:00-1:00)')
    ]
    assert rows(db, 'SELECT record_uri, recordings_found FROM plyr_moderation.scans ORDER BY 1') == [
        (flagged, 1),
        (clean, 0),
    ]
    assert rows(db, "SELECT indexed_at_us, attempts FROM plyr_moderation.rule_cursors WHERE name = 'tracks'") == [
        (30, 0)
    ]
    assert sorted(fingerprinter.scanned) == sorted([OTHER_AUDIO, NEXT_AUDIO])

    # an edit that keeps the audio comes round again but isn't paid for twice
    add_track(db, 1, NEXT_AUDIO, 50)
    drain(engine)
    assert len(fingerprinter.scanned) == 2
    assert rows(db, 'SELECT count(*) FROM plyr_moderation.events') == [(1,)]
    assert rows(db, "SELECT indexed_at_us FROM plyr_moderation.rule_cursors WHERE name = 'tracks'") == [(50,)]


def test_without_audd_tracks_wait_and_are_scanned_once_it_is_set(db, engine, fingerprinter) -> None:
    add_track(db, 1, NEXT_AUDIO, 10)
    drain(engine, cursors=(IndexedCover.cursor,))
    assert fingerprinter.scanned == []
    assert rows(db, "SELECT count(*) FROM plyr_moderation.rule_cursors WHERE name = 'tracks' AND attempts > 0") == [
        (0,)
    ]
    drain(engine)
    assert fingerprinter.scanned == [NEXT_AUDIO]


def test_a_first_run_starts_from_now_not_the_whole_catalog(db, engine, fingerprinter) -> None:
    add_track(db, 1, NEXT_AUDIO, 10)
    drain(engine, start_at_us=100)
    assert fingerprinter.scanned == []
    add_track(db, 2, NEXT_AUDIO, 200)
    drain(engine, start_at_us=100)
    assert fingerprinter.scanned == [NEXT_AUDIO]


def test_the_newest_rows_wait_for_earlier_ones_still_being_written(db, engine, fingerprinter) -> None:
    now = time.time_ns() // 1000
    settled = add_track(db, 1, NEXT_AUDIO, now - SETTLE_US - 1)
    add_track(db, 2, OTHER_AUDIO, now)
    drain(engine)
    assert fingerprinter.scanned == [NEXT_AUDIO]
    # indexed by a slower process, committed after the newer one: still ahead of the cursor
    add_track(db, 3, OTHER_AUDIO, now - 1_000_000)
    store = Store(TEST_DATABASE_URL, 'fm.plyr.track', settle_us=0)
    found = [t.uri for t in store.tracks_after(store.cursor_position('tracks'), 10)]
    store.close()
    assert settled not in found and len(found) == 2


def test_a_failing_scan_is_retried_then_passed_over(db, engine, fingerprinter) -> None:
    stuck = add_track(db, 1, NEXT_AUDIO, 10)
    add_track(db, 2, OTHER_AUDIO, 20)
    fingerprinter.failing.add(NEXT_AUDIO)

    for attempt in range(1, MAX_ATTEMPTS):
        drain(engine)
        assert rows(db, "SELECT indexed_at_us, attempts FROM plyr_moderation.rule_cursors WHERE name = 'tracks'") == [
            (0, attempt)
        ]
        assert OTHER_AUDIO not in fingerprinter.scanned

    drain(engine)  # the last attempt passes it over; the next run moves on
    drain(engine)
    assert rows(db, 'SELECT record_uri FROM plyr_moderation.scans') == [(stuck.replace('/1', '/2'),)]
    review = [(stuck, 'flagged_by_rule', 'rule:unscanned', "its audio couldn't be checked after 3 tries")]
    assert rows(db, 'SELECT subject_uri, action, actor, reason FROM plyr_moderation.events') == review

    # coming round and failing again doesn't open another
    add_track(db, 1, NEXT_AUDIO, 30)
    for _ in range(MAX_ATTEMPTS):
        drain(engine)
    assert rows(db, 'SELECT subject_uri, action, actor, reason FROM plyr_moderation.events') == review


def test_a_track_written_straight_to_its_pds_is_scanned_once_next_holds_its_audio(db, engine, fingerprinter) -> None:
    # blob only, or a blob beside an audioUrl on a host next doesn't hold
    direct = add_track(db, 1, None, 10, blob_cid='bafkreiblob1')
    elsewhere = add_track(db, 2, 'https://evil.example/a.mp3', 20, blob_cid='bafkreiblob2')
    drain(engine)
    assert fingerprinter.scanned == []

    direct_copy = mirror(db, direct, 'bafkreiblob1', 30)
    elsewhere_copy = mirror(db, elsewhere, 'bafkreiblob2', 40)
    fingerprinter.by_url[direct_copy] = played_through('Beartooth', 5)
    drain(engine)

    assert fingerprinter.scanned == [direct_copy, elsewhere_copy]
    assert rows(db, 'SELECT subject_uri, actor FROM plyr_moderation.events') == [(direct, 'scan:audd')]
    assert rows(db, 'SELECT record_uri, audio_url FROM plyr_moderation.scans ORDER BY 1') == [
        (direct, direct_copy),
        (elsewhere, elsewhere_copy),
    ]
    assert rows(db, "SELECT indexed_at_us FROM plyr_moderation.rule_cursors WHERE name = 'tracks'") == [(40,)]

    # a copy of an older blob isn't the record's audio
    add_track(db, 1, None, 50, blob_cid='bafkreiblob3')
    drain(engine)
    assert len(fingerprinter.scanned) == 2


def test_a_track_hosted_elsewhere_is_scanned_when_first_met_whatever_its_date(db, engine, fingerprinter) -> None:
    new, old = 'https://songs.example/new.mp3', 'https://songs.example/old.mp3'
    fingerprinter.by_url[old] = played_through('Beartooth', 5)
    add_track(db, 1, new, 10)
    uri = add_track(db, 2, old, 20, created_at_us=1)
    drain(engine)
    # both come round again
    add_track(db, 1, new, 30)
    add_track(db, 2, old, 40, created_at_us=1)
    drain(engine)
    assert fingerprinter.scanned == [new, old]
    assert rows(db, 'SELECT subject_uri, actor FROM plyr_moderation.events') == [(uri, 'scan:audd')]
    # an old record isn't a new upload: not in the volume count, not told as one
    assert rows(db, 'SELECT counted FROM plyr_moderation.uploads WHERE record_uri = ' + f"'{uri}'") == [(False,)]


def test_tracks_walked_before_uploads_were_remembered_are_not_new(db, engine, fingerprinter) -> None:
    add_track(db, 1, 'https://songs.example/walked.mp3', 10, created_at_us=1)
    drain(engine, start_at_us=50)  # the walk starts past it, so it has no row
    waiting = add_track(db, 2, 'https://songs.example/waiting.mp3', 60, created_at_us=1)
    with db.cursor() as cur:
        for name in ('0084_remember_walked_tracks.sql', '0087_remember_audio_walked.sql'):
            cur.execute((MIGRATIONS / name).read_text())
    assert waiting not in {uri for (uri,) in rows(db, 'SELECT record_uri FROM plyr_moderation.uploads')}
    add_track(db, 1, 'https://songs.example/walked.mp3', 70, created_at_us=1)
    drain(engine)
    assert fingerprinter.scanned == ['https://songs.example/waiting.mp3']


def test_a_known_track_is_scanned_again_when_its_audio_changes(db, engine, fingerprinter) -> None:
    first, second, third = (f'https://songs.example/{n}.mp3' for n in ('first', 'second', 'third'))
    elsewhere = add_track(db, 1, first, 10)
    stored = add_track(db, 2, NEXT_AUDIO, 20)
    drain(engine)
    assert fingerprinter.scanned == [first, NEXT_AUDIO]

    # an edit that keeps the audio changes nothing; one that points it at another file does
    add_track(db, 1, first, 30)
    add_track(db, 2, NEXT_AUDIO, 40)
    drain(engine)
    assert len(fingerprinter.scanned) == 2
    fingerprinter.by_url[second] = played_through('Beartooth', 5)
    add_track(db, 1, second, 50)
    add_track(db, 2, third, 60)
    drain(engine)
    add_track(db, 1, second, 70)
    add_track(db, 2, third, 80)
    drain(engine)
    assert fingerprinter.scanned[2:] == [second, third]
    assert rows(db, 'SELECT subject_uri, actor FROM plyr_moderation.events') == [(elsewhere, 'scan:audd')]
    # it still counts as one upload
    assert rows(db, 'SELECT record_uri, counted FROM plyr_moderation.uploads ORDER BY 1') == [
        (elsewhere, True),
        (stored, True),
    ]


def test_an_old_track_is_scanned_only_if_its_audio_changes(db, engine, fingerprinter) -> None:
    kept, swapped = 'https://audio.plyr.fm/kept.mp3', 'https://audio.plyr.fm/swapped.mp3'
    add_track(db, 1, kept, 10, created_at_us=1)
    add_track(db, 2, swapped, 20, created_at_us=1)
    drain(engine, start_at_us=50)  # walked before the worker remembered tracks
    with db.cursor() as cur:
        for name in ('0084_remember_walked_tracks.sql', '0087_remember_audio_walked.sql'):
            cur.execute((MIGRATIONS / name).read_text())
    add_track(db, 1, kept, 70, created_at_us=1)
    add_track(db, 2, 'https://songs.example/other.mp3', 80, created_at_us=1)
    drain(engine)
    assert fingerprinter.scanned == ['https://songs.example/other.mp3']


def test_audio_changed_while_its_blob_waits_for_a_copy_is_not_taken_as_scanned(db, engine, fingerprinter) -> None:
    link = 'https://songs.example/link.mp3'
    add_track(db, 1, link, 10, blob_cid='bafkreiblob1')
    drain(engine)
    assert fingerprinter.scanned == []
    # the blob is dropped before it was ever copied: the link is what plays
    add_track(db, 1, link, 20)
    drain(engine)
    assert fingerprinter.scanned == [link]


def test_an_edit_does_not_free_a_track_held_for_scan_budget(db, engine, fingerprinter, prober, monkeypatch) -> None:
    link = 'https://songs.example/long.mp3'
    prober.lengths.update({NEXT_AUDIO: 200, link: 250})
    monkeypatch.setattr(udfs, 'budget', PostgresBudget(TEST_DATABASE_URL))
    with db.cursor() as cur:
        cur.execute("UPDATE plyr_quota.allowances SET amount = 300 WHERE tier = 'new' AND meter = 'scan_seconds'")
    add_track(db, 1, NEXT_AUDIO, 10)
    uri = add_track(db, 2, link, 20)
    drain(engine)
    add_track(db, 2, link, 30)
    drain(engine)
    assert fingerprinter.scanned == [NEXT_AUDIO]
    assert rows(db, 'SELECT record_uri FROM plyr_moderation.scan_holds') == [(uri,)]


def test_a_dead_link_elsewhere_does_not_make_other_tracks_wait(db, engine, fingerprinter) -> None:
    dead = 'https://songs.example/gone.mp3'
    fingerprinter.failing.add(dead)
    add_track(db, 1, dead, 10)
    add_track(db, 2, NEXT_AUDIO, 20)
    drain(engine)
    assert fingerprinter.scanned == [dead, NEXT_AUDIO]
    assert rows(db, 'SELECT actor, reason FROM plyr_moderation.events') == [
        ('rule:unscanned', "its audio couldn't be checked after 1 try")
    ]


def add_cover(db, n: int, image_url: str | None, at_us: int) -> str:
    uri = add_track(db, n, None, at_us)
    with db.cursor() as cur:
        cur.execute('UPDATE plyr_index.track_records SET image_url = %s WHERE record_uri = %s', (image_url, uri))
    return uri


def add_list(db, n: int, cover_blob: str | None, at_us: int) -> str:
    uri = f'at://did:plc:uploader/fm.plyr.list/{n}'
    with db.cursor() as cur:
        cur.execute(
            """INSERT INTO plyr_index.list_records
               (record_uri, record_cid, owner_did, collection, name, cover_blob_cid, indexed_at_us)
               VALUES (%s, %s, 'did:plc:uploader', 'fm.plyr.list', %s, %s, %s)
               ON CONFLICT (record_uri) DO UPDATE SET indexed_at_us = EXCLUDED.indexed_at_us,
                   cover_blob_cid = EXCLUDED.cover_blob_cid, record_cid = EXCLUDED.record_cid""",
            (uri, f'lcid{n}-{at_us}', f'album {n}', cover_blob, at_us),
        )
    return uri


IMAGES = 'https://media.plyr.fm/images/'


def test_every_cover_next_shows_is_checked_however_it_was_written(db, engine, fingerprinter, image_scanner) -> None:
    pds_cover = add_cover(
        db, 1, 'https://pds.example/xrpc/com.atproto.sync.getBlob?did=did:plc:uploader&cid=bafkreicover1', 10
    )
    elsewhere = add_cover(db, 2, 'https://elsewhere.example/c.jpg', 20)
    add_cover(db, 3, 'https://images.plyr.fm/prodcover.jpg', 30)  # prod checked it at upload
    album = add_list(db, 1, 'bafkreialbum', 40)
    add_list(db, 2, None, 50)
    image_scanner.unsafe[f'{IMAGES}bafkreialbum?did=did:plc:uploader'] = Verdict(
        is_safe=False, severity='high', categories=['sexual'], reason='explicit nudity'
    )

    drain(engine)

    assert image_scanner.scanned == [
        f'{IMAGES}bafkreicover1?did=did:plc:uploader',
        'https://elsewhere.example/c.jpg',
        f'{IMAGES}bafkreialbum?did=did:plc:uploader',
    ]
    assert fingerprinter.scanned == []
    assert rows(db, 'SELECT subject_uri, action, actor, reason FROM plyr_moderation.events') == [
        (album, 'flagged_by_scan', 'scan:cover', 'high: sexual: explicit nudity')
    ]
    assert rows(db, 'SELECT record_uri, violations FROM plyr_moderation.image_scans ORDER BY 1') == [
        (album, 1),
        (pds_cover, 0),
        (elsewhere, 0),
    ]
    assert rows(db, 'SELECT name, indexed_at_us FROM plyr_moderation.rule_cursors ORDER BY 1') == [
        ('covers', 40),
        ('tracks', 30),
    ]

    # an edit that keeps the cover comes round again but isn't paid for twice; a new one is checked
    add_list(db, 1, 'bafkreialbum', 60)
    add_cover(db, 2, 'https://elsewhere.example/new.jpg', 70)
    drain(engine)
    assert image_scanner.scanned[3:] == ['https://elsewhere.example/new.jpg']


def test_a_failing_cover_scan_is_retried_then_passed_over(db, engine, fingerprinter, image_scanner) -> None:
    add_cover(db, 1, 'https://elsewhere.example/bad.jpg', 10)
    add_cover(db, 2, 'https://elsewhere.example/ok.jpg', 20)
    image_scanner.failing.add('https://elsewhere.example/bad.jpg')
    for _ in range(MAX_ATTEMPTS + 1):
        drain(engine)
    assert rows(db, 'SELECT image_url FROM plyr_moderation.image_scans') == [('https://elsewhere.example/ok.jpg',)]


def test_out_of_budget_tracks_are_held_then_scanned_the_next_day(
    db, engine, fingerprinter, prober, monkeypatch
) -> None:
    """the real quotas: a new account's hour a day, here five minutes."""
    prober.lengths.update({NEXT_AUDIO: 200, OTHER_AUDIO: 250})
    budget = PostgresBudget(TEST_DATABASE_URL)
    monkeypatch.setattr(udfs, 'budget', budget)
    with db.cursor() as cur:
        cur.execute("UPDATE plyr_quota.allowances SET amount = 300 WHERE tier = 'new' AND meter = 'scan_seconds'")
    # what the records claim doesn't decide the charge; the files' measured lengths do
    first = add_track(db, 1, NEXT_AUDIO, 10, duration=1)
    second = add_track(db, 2, OTHER_AUDIO, 20, duration=3_000_000_000)

    drain(engine)

    assert fingerprinter.scanned == [NEXT_AUDIO]
    assert rows(db, 'SELECT record_uri FROM plyr_moderation.scans') == [(first,)]
    assert rows(db, 'SELECT record_uri, owner_did, retry_at_us > 0 FROM plyr_moderation.scan_holds') == [
        (second, 'did:plc:uploader', True)
    ]
    assert rows(db, "SELECT subject, used FROM plyr_quota.usage WHERE meter = 'scan_seconds' ORDER BY 1") == [
        ('*', 200),
        ('did:plc:uploader', 200),
    ]
    assert rows(db, 'SELECT subject, clean, flagged FROM plyr_quota.standing') == [('did:plc:uploader', 1, 0)]
    assert rows(db, "SELECT indexed_at_us FROM plyr_moderation.rule_cursors WHERE name = 'tracks'") == [(20,)]

    # not before its day turns over
    drain(engine)
    assert fingerprinter.scanned == [NEXT_AUDIO]

    # the next day: the hold comes round first, is paid for, scanned and gone
    with db.cursor() as cur:
        cur.execute('UPDATE plyr_moderation.scan_holds SET retry_at_us = 0')
        cur.execute('DELETE FROM plyr_quota.usage')
    drain(engine)
    assert fingerprinter.scanned == [NEXT_AUDIO, OTHER_AUDIO]
    assert rows(db, 'SELECT count(*) FROM plyr_moderation.scan_holds') == [(0,)]
    assert rows(db, "SELECT subject, used FROM plyr_quota.usage WHERE subject <> '*'") == [('did:plc:uploader', 250)]
    assert rows(db, 'SELECT count(*) FROM plyr_moderation.events') == [(0,)]
    budget.close()


def test_a_held_track_that_keeps_failing_loses_its_hold(db, engine, fingerprinter) -> None:
    held = add_track(db, 1, NEXT_AUDIO, 10)
    with db.cursor() as cur:
        cur.execute(
            "INSERT INTO plyr_moderation.scan_holds (record_uri, owner_did, retry_at_us) VALUES (%s, 'did:plc:uploader', 0)",
            (held,),
        )
    fingerprinter.failing.add(NEXT_AUDIO)
    for _ in range(MAX_ATTEMPTS):
        drain(engine, start_at_us=100)
    assert rows(db, 'SELECT count(*) FROM plyr_moderation.scan_holds') == [(0,)]
    assert rows(db, 'SELECT subject_uri, actor, reason FROM plyr_moderation.events') == [
        (held, 'rule:unscanned', "its audio couldn't be checked after 3 tries")
    ]


def test_an_upload_burst_opens_one_review_of_the_account(db, engine, fingerprinter) -> None:
    for n in range(1, 26):
        add_track(db, n, None, n * 1_000_000)
    drain(engine)
    assert rows(db, 'SELECT subject_uri, actor, reason FROM plyr_moderation.events') == [
        ('did:plc:uploader', 'rule:volume', '20 tracks in a day')
    ]
    assert fingerprinter.scanned == []


DAY_US = 86_400_000_000


def test_tracks_indexed_again_are_not_counted_again(db, engine, fingerprinter) -> None:
    # a reconcile or reprojection moves every track's index time to one moment
    for n in range(1, 26):
        add_track(db, n, 'https://audio.plyr.fm/x.mp3', n * 1_000_000)
    drain(engine)
    for n in range(1, 26):
        add_track(db, n, 'https://audio.plyr.fm/x.mp3', 99_000_000)
    drain(engine, start_at_us=50_000_000)
    assert rows(db, 'SELECT count(*) FROM plyr_moderation.events') == [(1,)]
    assert rows(db, 'SELECT count(*) FROM plyr_moderation.uploads') == [(25,)]


def test_a_catalog_next_meets_late_is_not_a_burst(db, engine, fingerprinter) -> None:
    # 20 tracks made over months, indexed (or reprojected) together the first
    # time the worker sees them, all at one index time
    months_ago = time.time_ns() // 1000 - 90 * DAY_US
    for n in range(1, 21):
        add_track(db, n, 'https://audio.plyr.fm/x.mp3', 5_000_000, created_at_us=months_ago + n * DAY_US)
    drain(engine)
    assert rows(db, 'SELECT count(*) FROM plyr_moderation.events') == [(0,)]
    assert rows(db, 'SELECT count(*) FROM plyr_moderation.uploads WHERE NOT counted') == [(20,)]


def test_a_step_already_flagged_in_the_day_is_not_flagged_again(db, engine, fingerprinter) -> None:
    with db.cursor() as cur:
        cur.execute(
            """INSERT INTO plyr_moderation.events (subject_uri, action, actor, reason)
               VALUES ('did:plc:uploader', 'flagged_by_rule', 'rule:volume', '20 tracks in a day')"""
        )
    for n in range(1, 21):
        add_track(db, n, 'https://audio.plyr.fm/x.mp3', n * 1_000_000)
    drain(engine)
    assert rows(db, 'SELECT count(*) FROM plyr_moderation.events') == [(1,)]


def test_a_closed_track_counts_by_its_rkey(db, engine, fingerprinter) -> None:
    # a closed track's record lives in a space, so next has no createdAt for it
    store = Store(TEST_DATABASE_URL, 'fm.plyr.track')
    now = time.time_ns() // 1000
    fresh = add_track(db, 1, None, 1_000_000, created_at_us=None, rkey=tid(now - 60_000_000))
    stale = add_track(db, 2, None, 2_000_000, created_at_us=None, rkey=tid(now - 3 * DAY_US))
    odd = add_track(db, 3, None, 3_000_000, created_at_us=None, rkey='self')
    weighed = {t.uri: store.weigh_upload(t, now) for t in store.tracks_after((0, ''), 10)}
    store.close()
    assert (weighed[fresh].recent_uploads, weighed[fresh].upload) == (1, (now, True))
    assert (weighed[stale].recent_uploads, weighed[stale].upload) == (0, (now, False))
    assert (weighed[odd].recent_uploads, weighed[odd].upload) == (0, (now, False))


def tid(at_us: int) -> str:
    alphabet = '234567abcdefghijklmnopqrstuvwxyz'
    value, out = at_us << 10, ''
    for _ in range(13):
        out = alphabet[value % 32] + out
        value //= 32
    return out


def test_a_held_track_that_was_deleted_loses_its_hold(db, engine, fingerprinter) -> None:
    gone = add_track(db, 1, NEXT_AUDIO, 10, deleted=True)
    with db.cursor() as cur:
        cur.execute(
            "INSERT INTO plyr_moderation.scan_holds (record_uri, owner_did, retry_at_us) VALUES (%s, 'did:plc:uploader', 9e18)",
            (gone,),
        )
    drain(engine, start_at_us=100)
    assert rows(db, 'SELECT count(*) FROM plyr_moderation.scan_holds') == [(0,)]
