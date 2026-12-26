"""Runs the moderation jobs every ten minutes: the scan, the posts, the written rules and the messages.

    worker.py loop                 what the Fly machine runs
    worker.py hold -- <command>    one command, once no other copy is running

Only one copy works at a time, wherever it runs: each holds a lock in Postgres for as
long as it is connected, and a second one waits. A copy that loses its connection has
lost the lock too, so it stops what it is doing.
"""

import json
import os
import signal
import subprocess
import sys
import time
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path

import psycopg

HERE = Path(__file__).resolve().parent
SERVICES = HERE.parent
OSPREY = SERVICES / 'osprey/.osprey'
LOCK = "hashtextextended('plyr-moderation-worker', 0)"
EVERY_SECONDS = 600
SHARED = ('PATH', 'HOME', 'LANG', 'TMPDIR', 'DATABASE_URL')


@dataclass(frozen=True)
class Step:
    name: str
    command: tuple[str, ...]
    cwd: Path
    # what it gets besides SHARED, so a step holds only the credentials it uses
    env: tuple[str, ...] = ()
    seconds: int = 300
    # everything the scan has done is committed as it goes; a post cut off before it is
    # recorded would go out again
    stop_midway: bool = False
    settings: dict[str, str] = field(default_factory=dict)


def python(service: str, *args: str) -> tuple[str, ...]:
    return (str(SERVICES / service / '.venv/bin/python'), '-m', *args)


def herald(job: str) -> Step:
    account = ('HERALD_HANDLE', 'HERALD_APP_PASSWORD')
    return Step(f'herald {job}', python('herald', 'plyr_herald', job), SERVICES / 'herald', account)


# the rules close the obvious cases before the queue message names what is left
STEPS = (
    # what osprey/scripts/run does, without installing osprey again on every pass
    Step(
        'scan',
        (
            str(OSPREY / '.venv/bin/python'),
            'osprey_worker/src/osprey/worker/cli/sinks.py',
            'run-rules-sink',
            '--no-pooled',
        ),
        OSPREY,
        ('AUDD_API_TOKEN', 'ANTHROPIC_API_KEY'),
        seconds=900,
        stop_midway=True,
        settings={
            'OSPREY_DRAIN_ONCE': 'true',
            'OSPREY_RULES_PATH': str(SERVICES / 'osprey/rules'),
            'OSPREY_INPUT_STREAM_SOURCE': 'plugin',
            'DD_TRACE_ENABLED': 'false',
            'DD_DOGSTATSD_DISABLE': 'true',
        },
    ),
    herald('decisions'),
    herald('digest'),
    Step('rules', python('moderation', 'plyr_moderation', 'rules'), SERVICES / 'moderation', ('ANTHROPIC_API_KEY',)),
    herald('queue'),
    herald('rules-daily'),
    herald('uploads'),
)


class Lost(Exception):
    """the connection that held the lock is gone"""


class Lock:
    def __init__(self, url: str) -> None:
        # behind a pooler the lock would belong to a connection someone else gets next
        if '-pooler.' in url:
            raise SystemExit('use the direct database host: a pooled connection cannot hold the lock')
        self.url = url
        self.conn: psycopg.Connection | None = None

    def try_take(self) -> bool:
        self.drop()
        self.conn = psycopg.connect(
            self.url,
            autocommit=True,
            connect_timeout=10,
            application_name='plyr-moderation-worker',
            keepalives_idle=10,
            keepalives_interval=5,
            keepalives_count=3,
            tcp_user_timeout=15_000,
        )
        if self.conn.execute(f'SELECT pg_try_advisory_lock({LOCK})').fetchone()[0]:
            return True
        self.drop()
        return False

    def check(self) -> None:
        try:
            assert self.conn is not None
            self.conn.execute('SELECT 1')
        except (AssertionError, psycopg.Error) as error:
            self.drop()
            raise Lost from error

    def drop(self) -> None:
        if self.conn is not None:
            self.conn.close()
            self.conn = None


class Worker:
    def __init__(self, lock: Lock, steps: tuple[Step, ...] = STEPS, poll: float = 5.0) -> None:
        self.lock = lock
        self.steps = steps
        self.poll = poll
        self.stopping = False

    def stop(self, *_: object) -> None:
        self.stopping = True

    def take(self) -> bool:
        """Waits for the lock. False when told to stop first."""
        waiting = False
        while not self.stopping:
            try:
                if self.lock.try_take():
                    return True
                if not waiting:
                    say('info', 'another copy is running; waiting for it')
                waiting = True
            except psycopg.Error as error:
                say('warn', 'moderation worker could not reach the database', error=type(error).__name__)
            self.wait(self.poll)
        return False

    def wait(self, seconds: float) -> None:
        end = time.monotonic() + seconds
        while not self.stopping and time.monotonic() < end:
            time.sleep(min(1.0, max(0.0, end - time.monotonic())))

    def run(self, step: Step, env: dict[str, str] | None = None) -> bool:
        if env is None:
            env = {name: os.environ[name] for name in (*SHARED, *step.env) if name in os.environ}
            env |= step.settings
        child = subprocess.Popen(step.command, cwd=step.cwd, env=env, start_new_session=True)
        end = time.monotonic() + step.seconds
        try:
            while True:
                try:
                    return child.wait(timeout=self.poll) == 0
                except subprocess.TimeoutExpired:
                    self.lock.check()
                if time.monotonic() > end:
                    say('error', 'moderation step timed out', step=step.name)
                    return False
                if self.stopping and step.stop_midway:
                    return False
        finally:
            if child.poll() is None:
                end_group(child)

    def once(self) -> list[str]:
        """One pass. A step that fails doesn't hold the later ones back. Returns those that failed."""
        failed = []
        for step in self.steps:
            if self.stopping:
                break
            self.lock.check()
            if not self.run(step) and not self.stopping:
                failed.append(step.name)
        return failed

    def loop(self, every: float = EVERY_SECONDS) -> None:
        while self.take():
            try:
                while not self.stopping:
                    started = time.monotonic()
                    failed = self.once()
                    if self.stopping:
                        break
                    seconds = round(time.monotonic() - started)
                    say(
                        'error' if failed else 'info', 'moderation pass done', failed=', '.join(failed), seconds=seconds
                    )
                    while not self.stopping and time.monotonic() - started < every:
                        self.wait(min(30.0, every - (time.monotonic() - started)))
                        self.lock.check()
            except Lost:
                say('warn', 'moderation worker lost its lock')
        self.lock.drop()


def end_group(child: subprocess.Popen[bytes]) -> None:
    for number in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(child.pid, number)
            child.wait(timeout=10)
            return
        except ProcessLookupError:
            return
        except subprocess.TimeoutExpired:
            continue


def say(level: str, message: str, **attributes: str | int) -> None:
    """To the machine's log and to Logfire, where an alert notices when passes stop."""
    print(level, message, attributes or '', flush=True)
    token = os.environ.get('LOGFIRE_WRITE_TOKEN')
    if not token:
        return
    values = [{'key': k, 'value': {'stringValue': str(v)}} for k, v in attributes.items()]
    record = {
        'timeUnixNano': str(time.time_ns()),
        'severityNumber': {'info': 9, 'warn': 13, 'error': 17}[level],
        'severityText': level,
        'body': {'stringValue': message},
        'attributes': values,
    }
    service = {'attributes': [{'key': 'service.name', 'value': {'stringValue': 'plyr-moderation-worker'}}]}
    body = {'resourceLogs': [{'resource': service, 'scopeLogs': [{'logRecords': [record]}]}]}
    request = urllib.request.Request(
        os.environ.get('LOGFIRE_LOGS_URL', 'https://logfire-us.pydantic.dev/v1/logs'),
        json.dumps(body).encode(),
        {'Authorization': token, 'content-type': 'application/json'},
    )
    try:
        urllib.request.urlopen(request, timeout=10).close()
    except OSError as error:
        print('warn could not reach logfire:', type(error).__name__, flush=True)


def main(args: list[str]) -> int:
    url = os.environ['DATABASE_URL']
    for scheme in ('postgresql+psycopg:', 'postgresql+psycopg2:', 'postgresql+asyncpg:'):
        url = url.replace(scheme, 'postgresql:')
    worker = Worker(Lock(url))
    for number in (signal.SIGTERM, signal.SIGINT):
        signal.signal(number, worker.stop)
    if args == ['loop']:
        missing = [n for n in ('ANTHROPIC_API_KEY', 'HERALD_HANDLE', 'HERALD_APP_PASSWORD') if not os.environ.get(n)]
        if missing:
            raise SystemExit(f'not set: {", ".join(missing)}')
        if not os.environ.get('AUDD_API_TOKEN'):
            # osprey then checks covers only and leaves its place among the tracks where it
            # is; the public list of new tracks waits with it, so it names none unscanned
            say('warn', 'AUDD_API_TOKEN is not set: tracks wait unscanned and the digest waits')
            worker.steps = tuple(s for s in worker.steps if s.name != 'herald digest')
        worker.loop()
        return 0
    if args[:2] == ['hold', '--'] and args[2:]:
        if not worker.take():
            return 1
        try:
            step = Step('hold', tuple(args[2:]), Path.cwd(), seconds=1800)
            return 0 if worker.run(step, dict(os.environ)) else 1
        except Lost:
            print('lost the lock', file=sys.stderr)
            return 1
        finally:
            worker.lock.drop()
    print(__doc__, file=sys.stderr)
    return 64


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
