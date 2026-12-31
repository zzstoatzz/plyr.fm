"""Run the Zig executable against disposable Postgres and local service doubles."""

import io
import json
import os
import pathlib
import subprocess
import sys
import threading
import time
import tomllib
from datetime import UTC, datetime
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Any
from urllib.parse import parse_qs, urlsplit

import psycopg
from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parents[1]
os.environ.setdefault('ZDS_BIN', '')
os.environ.setdefault('GROUP_HOST_BIN_DIR', '')
sys.path.extend(str(ROOT.parent / d / 'src') for d in ('moderation', 'herald', 'osprey'))
sys.path.append(str(ROOT.parent / 'api/scripts'))

from plyr_herald import decisions, digest, queue, uploads
from plyr_herald.text import plain
from plyr_moderation import rules, triage
from plyr_moderation.store import Pending, Store
from plyr_osprey.evidence import others_playing_through
from plyr_osprey.fingerprint import ScanPlan, matches_from
from test_moderation_group import World

HEARTBEAT = threading.Event()
LOGS: list[dict] = []
BOT = 'did:plc:bot'
SITE = 'https://plyr.fm'
OWNER = 'did:plc:tester'
URI = f'at://{OWNER}/fm.plyr.track/'
MEMBERS = [BOT, 'did:plc:a', 'did:plc:b']
REQUESTS = [
    {
        'member': 'did:plc:c',
        'createdAt': '2026-12-01T00:00:00Z',
        'message': "I'd like to help",
        'actor': {'did': 'did:plc:c', 'handle': 'casey.test'},
    }
]
DMS: list[tuple[str, dict]] = []
POSTS: list[dict] = []
FAIL: set[str] = set()
AUDD: list[dict] = []
CLAUDE: list[dict] = []
STAMP = datetime.now(UTC).isoformat()
TRACK = {
    'id': 'trk_test',
    'record': {'uri': URI + 'one'},
    'artist': {'did': OWNER, 'profile': {'display_name': 'Test'}},
    'metadata': {'created_at': STAMP, 'title': 'Music 🎶'},
    'media': {'artwork': {'url': 'https://media.test/art'}},
}
ALBUM = {
    'record': {'uri': f'at://{OWNER}/fm.plyr.list/alb'},
    'object': 'album',
    'metadata': {'created_at': STAMP, 'name': 'Album'},
    'owner': TRACK['artist'],
    'metrics': {'available_count': 1},
}
MATCH = {
    'status': 'success',
    'result': [
        {
            'offset': i * 12000,
            'songs': [{'artist': a, 'title': 'Song', 'timecode': f'0:{i * 12:02}'} for a in ('Other', 'Test')],
        }
        for i in range(4)
    ],
}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args: Any) -> None:
        pass

    def do_GET(self) -> None:
        url = urlsplit(self.path[1:])
        method = url.path.split('/')[-1]
        query = parse_qs(url.query)
        raw = self.rfile.read(int(self.headers.get('Content-Length', '0')))
        data = json.loads(raw) if raw and self.headers.get_content_type() == 'application/json' else {}
        status = 200
        result: Any = {}
        if method in FAIL:
            status = 503
        elif url.hostname == 'logfire-us.pydantic.dev':
            LOGS.append(data['resourceLogs'][0]['scopeLogs'][0]['logRecords'][0])
            HEARTBEAT.set()
        elif method == 'com.atproto.server.createSession':
            result = {'did': BOT if 'wrong' not in FAIL else 'did:plc:wrong', 'accessJwt': 'session'}
        elif method == 'com.atproto.server.getServiceAuth':
            assert self.headers['Authorization'] == 'Bearer session'
            assert query['aud'] == ['did:web:groups.test']
            result = {'token': query['lxm'][0]}
        elif method.startswith('org.atgrp.'):
            assert self.headers['Authorization'] == 'Bearer ' + method
            assert query['group'] == ['did:plc:mods']
            if method.endswith('listMembers'):
                result = {
                    'members': [
                        {'actor': {'did': d}, 'roles': [{'role': 'member'}]}
                        for d in (MEMBERS[2:] if 'cursor' in query else MEMBERS[:2])
                    ]
                }
                if 'cursor' not in query:
                    result['cursor'] = 'page 2'
            else:
                result = {'requests': REQUESTS}
        elif method.startswith('chat.'):
            assert self.headers['atproto-proxy'] == 'did:web:api.bsky.chat#bsky_chat'
            if method.endswith('getConvoForMembers') and query['members'] == ['did:plc:restricted']:
                status, result = 400, {'error': 'NotFollowedBySender'}
            elif method.endswith('getConvoForMembers'):
                result = {'convo': {'id': query['members'][0]}}
            elif data['convoId'] in FAIL:
                status = 403
            else:
                DMS.append((data['convoId'], data['message']))
                result = {'id': 'sent'}
        elif method == 'com.atproto.repo.createRecord':
            record = data['record']
            if 'reply' in record and 'reply' in FAIL:
                status = 503
            else:
                POSTS.append(record)
                result = {'uri': f'at://{BOT}/app.bsky.feed.post/{len(POSTS)}', 'cid': f'cid{len(POSTS)}'}
        elif method == 'com.atproto.repo.uploadBlob':
            assert len(raw) < 1000000 and Image.open(io.BytesIO(raw)).size == (1200, 675)
            result = {'blob': {'$type': 'blob'}}
        elif method.endswith('listTracks'):
            result = {
                'data': [
                    TRACK,
                    dict(TRACK, access={'visibility': 'private'}),
                    dict(TRACK, moderation={'account_labels': ['ai']}),
                ]
            }
        elif method.endswith('listPlaylists'):
            result = {'data': []}
        elif method.endswith('listAlbums'):
            result = {'data': [ALBUM]}
        elif url.hostname == 'enterprise.audd.io':
            args = parse_qs(raw.decode())
            AUDD.append(args)
            result = MATCH if args['url'][0].endswith('/one') else {'status': 'success', 'result': []}
            if 'audd' in FAIL:
                result = {'status': 'error'}
        elif url.hostname == 'musicbrainz.org':
            if method == 'artist':
                result = (
                    {'artists': [{'name': 'Alias', 'id': 'art'}]} if 'Alias' in query['query'][0] else {'artists': []}
                )
            else:
                result = {'relations': [{'url': {'resource': f'https://bsky.app/profile/{OWNER}'}}]}
        elif url.hostname == 'api.listenbrainz.org':
            result = [{'total_user_count': 5}]
        elif method == 'art':
            img = io.BytesIO()
            Image.new('RGB', (100, 100), 'navy').save(img, 'PNG')
            result = img.getvalue()
        elif url.hostname == 'api.anthropic.com':
            CLAUDE.append(data)
            answer = (
                {'is_safe': False, 'severity': 'high', 'violated_categories': ['gore'], 'explanation': 'fixture'}
                if data['max_tokens'] == 4096
                else {'decision': 'nothing_wrong', 'sure': True, 'reason': 'fixture'}
            )
            result = {'stop_reason': 'end_turn', 'content': [{'type': 'text', 'text': json.dumps(answer)}]}
        else:
            raise AssertionError(url)
        self.send_response(status)
        self.send_header('Content-Type', 'image/png' if isinstance(result, bytes) else 'application/json')
        self.end_headers()
        self.wfile.write(result if isinstance(result, bytes) else json.dumps(result).encode())

    do_POST = do_GET


def exercise(world: World, port: int) -> None:
    assert json.loads((ROOT / 'src/rules.json').read_text()) == tomllib.loads(
        (ROOT.parent / 'moderation/src/plyr_moderation/rules.toml').read_text()
    )
    env = {
        'PATH': os.environ['PATH'],
        'DATABASE_URL': world.db,
        'FIXTURE_PORT': str(port),
        'HERALD_HANDLE': 'bot.test',
        'HERALD_DID': BOT,
        'HERALD_APP_PASSWORD': 'fake',
        'HERALD_MODERATOR_DIDS': 'did:plc:operator',
        'HERALD_DIGEST_HOUR': '0',
        'HERALD_RULES_HOUR': '0',
        'ANTHROPIC_API_KEY': 'fake',
        'AUDD_API_TOKEN': 'fake',
        'OSPREY_START_AT_US': '0',
        'OSPREY_COVERS_START_AT_US': '0',
        'MODERATION_GROUP_HOST': 'https://groups.test',
        'MODERATION_GROUP_HOST_DID': 'did:web:groups.test',
        'MODERATION_GROUP_DID': 'did:plc:mods',
        'MODERATION_GROUP_URL': 'https://groups.test/g/mods',
    }

    def run(job: str, *, fails: bool = False, **settings: str) -> str:
        p = subprocess.run(
            [ROOT / 'zig-out/bin/fixture', *job.split()],
            env=env | settings,
            capture_output=True,
            text=True,
            check=False,
            timeout=40,
        )
        assert (p.returncode == 0) != fails and p.returncode >= 0, (job, p.returncode, p.stderr)
        return p.stderr

    db = psycopg.connect(world.db, autocommit=True)

    def rows(q: str, *args: Any) -> list[tuple]:
        return db.execute(q, args).fetchall()

    def insert(key: str, duration: int = 48, art: bool = False, artist: str = 'Test', host: str = 'media.test') -> None:
        db.execute(
            """insert into plyr_index.track_records(record_uri,owner_did,collection,rkey,deleted,commit_rev,indexed_at_us,record_cid,title,artist_name,file_type,record_created_at,record_created_at_us,audio_url,duration_seconds,image_url)
        values(%s,%s,'fm.plyr.track',%s,false,'rev',(select coalesce(max(indexed_at_us),0)+1 from plyr_index.track_records),'cid','Music 🎶',%s,'mp3',%s,%s,%s,%s,%s)""",
            (
                URI + key,
                OWNER,
                key,
                artist,
                STAMP,
                time.time_ns() // 1000,
                f'https://{host}/{key}',
                duration,
                'https://media.test/art' if art else None,
            ),
        )

    def event(uri: str, action: str, actor: str, reason: str = '', category: str | None = None) -> None:
        db.execute(
            "insert into plyr_moderation.events(subject_uri,action,actor,reason,reason_type,created_at) values(%s,%s,%s,%s,%s,now()-interval '30 seconds')",
            (uri, action, actor, reason, category),
        )

    run('hold -- /usr/bin/true')
    run('hold -- /usr/bin/false', fails=True)
    assert 'DirectConnectionRequired' in run('once', fails=True, DATABASE_URL='postgresql://host-pooler.invalid/db')
    with subprocess.Popen(
        [ROOT / 'zig-out/bin/fixture', 'hold', '--', 'sleep', '60'], env=env, stderr=subprocess.PIPE, text=True
    ) as held:
        try:
            for _ in range(150):
                locks = rows("select pid from pg_locks where locktype='advisory' and granted")
                if locks:
                    break
                time.sleep(0.05)
            assert len(locks) == 1
            db.execute('select pg_terminate_backend(%s)', (locks[0][0],))
            assert held.wait(timeout=15) != 0
            assert 'CommandInterrupted' in held.stderr.read()
        finally:
            if held.poll() is None:
                held.terminate()
    print('pooled connection refused, lock loss interrupted child OK')
    db.execute("select pg_advisory_lock(hashtextextended('plyr-moderation-worker',0))")
    assert 'LockBusy' in run('once', fails=True)
    db.execute('select pg_advisory_unlock_all()')
    run(
        'once',
        HERALD_RULES_HOUR='24',
        AUDD_API_TOKEN='',
        MODERATION_GROUP_HOST='',
        MODERATION_GROUP_HOST_DID='',
        MODERATION_GROUP_DID='',
        MODERATION_GROUP_URL='',
    )
    assert not AUDD and not POSTS
    FAIL.add('wrong')
    run('groups', fails=True)
    FAIL.clear()
    FAIL.add(MEMBERS[2])
    run('groups', fails=True)
    assert [d for d, _ in DMS] == [MEMBERS[1]]
    FAIL.clear()
    run('groups')
    run('groups')
    assert [d for d, _ in DMS] == MEMBERS[1:]
    assert all(
        '@casey.test' in m['text']
        and REQUESTS[0]['message'] in m['text']
        and m['facets'][0]['features'][0]['uri'] == env['MODERATION_GROUP_URL']
        for _, m in DMS
    )
    FAIL.add('org.atgrp.internal.listMembers')
    run('groups', fails=True)
    FAIL.clear()
    REQUESTS.clear()
    MEMBERS.remove('did:plc:a')
    MEMBERS.append('did:plc:restricted')
    MEMBERS.append('did:plc:c')
    run('groups')
    run('groups')
    assert len(DMS) == 3 and DMS[-1][0] == 'did:plc:c' and "You're in" in DMS[-1][1]['text']
    REQUESTS.append({'member': 'did:plc:d', 'createdAt': STAMP})
    run('groups')
    run('groups')
    assert [d for d, _ in DMS[3:]] == [d for d in MEMBERS[1:] if d != 'did:plc:restricted']
    MEMBERS.remove('did:plc:restricted')
    assert not POSTS
    print('lock, missing token, wrong bot, pagination, partial delivery, removal, welcome, dedup OK')
    insert('one')
    insert('two', art=True)
    run('scan', FIXTURE_DURATION='48')
    assert len(AUDD) == 2 and AUDD[0]['limit'] == [ScanPlan.for_length(48).params()['limit']]
    expected = '\n'.join(e.describe() for e in others_playing_through(matches_from(MATCH), '', '', 1, 'Test'))
    flags = rows('select actor,reason from plyr_moderation.events order by id')
    assert flags == [('scan:audd', expected), ('scan:cover', 'high: gore: fixture')], flags
    run('scan')
    assert len(AUDD) == 2 and len(CLAUDE) == 1
    assert CLAUDE[0]['messages'][0]['content'][1]['source']['media_type'] == 'image/png'
    run('uploads')
    expected_msg = uploads.render([uploads.Upload(URI + k, 'Music 🎶', 'Test', 0) for k in ('one', 'two')], SITE)
    assert DMS[-1][1]['text'] == plain(expected_msg)
    print('audio evidence, self-match, cover, scan replay, upload DM OK')
    for k in ('own', 'mix', 'alias', 'report', 'allowed', 'before', 'repeat', 'unscanned', 'again'):
        insert(k, 1500 if k == 'mix' else 48)
    for k, reason in [
        ('own', 'Test - Mine (0:00-0:48)'),
        ('mix', 'Alpha - A (0:00-1:00)\nBravo - B (1:00-2:00)'),
        ('alias', 'Alias - Song (0:00-0:48)'),
    ]:
        event(URI + k, 'flagged_by_scan', 'scan:audd', reason)
    event(URI + 'report', 'reported', OWNER, 'please check', 'spam')
    event(URI + 'gone', 'flagged_by_scan', 'scan:audd')
    event(URI + 'repeat', 'reported', OWNER, '', 'spam')
    event(URI + 'repeat', 'acknowledged', OWNER)
    event(URI + 'repeat', 'reported', OWNER, '', 'spam')
    event(URI + 'again', 'reopened', OWNER)
    event(URI + 'unscanned', 'flagged_by_rule', 'rule:unscanned', 'failed')
    run('rules')
    item = next(item for item in Store(db).waiting() if item.subject == URI + 'one')
    want = rules.judge(Store(db).item(item), rules.load())
    assert rows(
        'select rule,verdict,mode,note from plyr_moderation.rule_verdicts where subject_uri=%s', URI + 'one'
    ) == [(want.rule, want.action, want.mode, want.note)]
    assert rows('select rule,mode from plyr_moderation.rule_verdicts where subject_uri=%s', URI + 'one') == [
        ('full_copy', 'dry_run')
    ]
    event(URI + 'allowed', 'flagged_by_scan', 'scan:audd', 'Cleared - Music (0:00-0:48)')
    event(URI + 'allowed', 'override_allow', OWNER)
    event(URI + 'before', 'flagged_by_scan', 'scan:audd', 'Cleared - Music (0:00-0:48)')
    run('rules')
    store = Store(db)
    for key in ('two', 'own', 'mix', 'report', 'gone', 'repeat', 'again', 'unscanned', 'before', 'alias'):
        actual = rows(
            'select rule,verdict,mode,note from plyr_moderation.rule_verdicts where subject_uri=%s', URI + key
        )[0]
        if key == 'alias':
            assert actual[:3] == ('known_alias', 'acknowledged', 'dry_run'), actual
            continue
        if key in ('report', 'unscanned', 'two'):
            want = triage.verdict(triage.Answer('nothing_wrong', True, 'fixture'), 'on', key == 'two')
        else:
            latest = rows('select opening_id from plyr_moderation.rule_verdicts where subject_uri=%s', URI + key)[0][0]
            item = store.item(Pending(URI + key, latest, latest))
            want = rules.judge(item, rules.load())
        assert actual == (want.rule, want.action, want.mode, want.note), (key, actual, want)
    reads = len(CLAUDE)
    run('rules')
    assert len(CLAUDE) == reads
    print('written verdicts, alias, triage, reopens, report protection OK')
    db.execute("update plyr_moderation.events set created_at=now()-interval '30 seconds'")
    run('rules-daily')
    assert 'automatically' in DMS[-1][1]['text']
    run('queue')
    assert 'new to look at' in DMS[-1][1]['text']
    assert 'gone' not in DMS[-1][1]['text']
    event(URI + 'report', 'reported', OWNER, 'a note', 'spam')
    run('queue')
    expected_queue = queue.render(
        [queue.Entry(1, URI + 'report', 'reported', OWNER, 'spam', 'a note', 'Music 🎶', 'Test')], SITE
    )
    assert DMS[-1][1]['text'] == plain(expected_queue), DMS[-1]
    event(URI + 'one', 'override_exclude', OWNER, 'test_reason')
    event(URI + 'one', 'override_clear', OWNER)
    preview = run('decisions --dry-run')
    assert 'removed a track' in preview and not POSTS
    run('decisions')
    assert len(POSTS) == 2, POSTS
    for i, action in enumerate(['override_exclude', 'override_clear']):
        ev = decisions.Event(
            i, URI + 'one', action, 'test_reason' if not i else '', cleared='override_exclude' if i else None
        )
        assert POSTS[i]['text'] == plain(decisions.render(ev, decisions.subject_of(ev, SITE), bool(i)).segments)
    assert POSTS[1]['reply']['root']['cid'] == 'cid1'
    FAIL.add('reply')
    run('digest', fails=True)
    FAIL.clear()
    run('digest')
    run('once', FIXTURE_DURATION='48')
    today = digest.Digest('', (digest.track_item(TRACK, SITE),), (digest.list_item(ALBUM, SITE),))
    assert [p['text'] for p in POSTS[2:]] == [
        plain(digest.root_text(today)),
        *[plain(reply) for reply in digest.replies(today)],
    ], POSTS
    assert POSTS[-1]['reply']['root']['cid'] == 'cid3'
    assert POSTS[-1]['reply']['parent']['cid'] == 'cid4'
    print('queue, daily, decision privacy, public thread, card, digest reply resume OK')
    db.execute("""insert into plyr_moderation.account_label_policies values('did:plc:ai','["ai"]',1,null)""")
    event('did:plc:ai', 'flagged_by_rule', 'rule:volume', '20 tracks in a day')
    run('rules')
    assert rows("select rule from plyr_moderation.rule_verdicts where subject_uri='did:plc:ai'") == [('labelled_ai',)]
    for i in range(9):
        insert(f'volume{i}')
    run('scan', FIXTURE_DURATION='48')
    assert rows("select reason from plyr_moderation.events where subject_uri=%s and actor='rule:volume'", OWNER) == [
        ('20 tracks in a day',)
    ]
    db.execute('update plyr_index.track_records set indexed_at_us=100')
    calls = len(AUDD)
    run('scan')
    assert len(AUDD) == calls
    db.execute("update plyr_quota.usage set used=108000 where subject='*' and meter='scan_seconds'")
    insert('held')
    run('scan')
    assert rows('select record_uri from plyr_moderation.scan_holds') == [(URI + 'held',)]
    db.execute('update plyr_quota.usage set used=0')
    db.execute('update plyr_moderation.scan_holds set retry_at_us=1')
    run('scan', FIXTURE_DURATION='901')
    assert not rows('select 1 from plyr_moderation.scan_holds')
    assert AUDD[-1]['skip'] == ['1'] and AUDD[-1]['limit'] == ['38']
    for k in ('dead', 'store'):
        insert(k, host='media.test' if k == 'dead' else 'plyr-next-audio.n8-3e9.workers.dev')
    before = rows('select used from plyr_quota.usage where subject=%s', OWNER)
    FAIL.add('audd')
    run('scan', fails=True)
    run('scan', fails=True)
    run('scan')
    assert rows('select used from plyr_quota.usage where subject=%s', OWNER) == before
    assert rows("select reason from plyr_moderation.events where actor='rule:unscanned' order by id desc limit 2") == [
        ("its audio couldn't be checked after 3 tries",),
        ("its audio couldn't be checked after 1 try",),
    ]
    print('labelled AI, volume, replay, quota hold and release, stride, failure refunds and retries OK')
    FAIL.clear()
    FAIL.add('org.atgrp.listJoinRequests')
    with subprocess.Popen(
        [ROOT / 'zig-out/bin/fixture', 'loop'],
        env=env | {'LOGFIRE_WRITE_TOKEN': 'fake'},
        stderr=subprocess.PIPE,
        text=True,
    ) as worker:
        try:
            assert HEARTBEAT.wait(25)
            assert LOGS[-1]['body']['stringValue'] == 'moderation pass done'
            assert LOGS[-1]['severityText'] == 'error'
            assert LOGS[-1]['attributes'][0]['value']['stringValue'] == 'groups'
        finally:
            worker.terminate()
            assert worker.wait(timeout=10) == 0
        assert 'uploads finished' in worker.stderr.read()
    print('later jobs run after group failure, Logfire heartbeat and graceful shutdown OK')
    db.close()


def main() -> None:
    world = World()
    try:
        world.database()
        with HTTPServer(('127.0.0.1', 0), Handler) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            exercise(world, server.server_port)
            server.shutdown()
    finally:
        world.close()


if __name__ == '__main__':
    main()
