import os
import subprocess
import sys
import threading
import time
from pathlib import Path

import psycopg
import pytest

sys.path.insert(0, str(Path(__file__).parents[1]))
import worker as w

URL = os.environ['TEST_DATABASE_URL']


def step(name, code, **more):
    return w.Step(name, (sys.executable, '-c', code), Path('/tmp'), **more)


def make(*steps):
    return w.Worker(w.Lock(URL), steps, poll=0.2)


def append(path, word):
    return f"open({str(path)!r}, 'a').write({word + chr(10)!r})"


def kill_connections():
    with psycopg.connect(URL, autocommit=True) as conn:
        conn.execute(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'plyr-moderation-worker'"
        )


def test_only_one_copy_works(tmp_path):
    log = tmp_path / 'log'
    slow = f'import time; {append(log, "start")}; time.sleep(.5); {append(log, "end")}'
    copies = [make(step('post', slow)) for _ in range(3)]
    threads = [threading.Thread(target=c.loop, args=(0.1,)) for c in copies]
    for t in threads:
        t.start()
    time.sleep(3)
    for c in copies:
        c.stop()
    for t in threads:
        t.join()
    lines = log.read_text().split()
    assert len(lines) >= 4
    assert lines == ['start', 'end'] * (len(lines) // 2)


def test_the_next_copy_takes_over():
    first, second = w.Lock(URL), w.Lock(URL)
    assert first.try_take()
    assert not second.try_take()
    first.drop()
    assert second.try_take()
    second.drop()


def test_losing_the_lock_ends_the_step(tmp_path):
    late = tmp_path / 'late'
    worker = make(step('post', f'import time; time.sleep(3); {append(late, "posted")}'))
    assert worker.take()
    threading.Timer(0.5, kill_connections).start()
    with pytest.raises(w.Lost):
        worker.once()
    time.sleep(3)
    assert not late.exists()


def test_a_failed_step_does_not_hold_back_the_rest(tmp_path):
    log = tmp_path / 'log'
    worker = make(step('scan', 'raise SystemExit(1)'), step('post', append(log, 'posted')))
    assert worker.take()
    assert worker.once() == ['scan']
    assert log.read_text() == 'posted\n'
    worker.lock.drop()


def test_a_step_that_hangs_is_ended():
    worker = make(step('scan', 'import time; time.sleep(60)', seconds=1))
    assert worker.take()
    started = time.monotonic()
    assert worker.once() == ['scan']
    assert time.monotonic() - started < 10
    worker.lock.drop()


@pytest.mark.parametrize('stop_midway', [True, False])
def test_stopping_lets_a_post_finish_but_not_a_scan(tmp_path, stop_midway):
    log = tmp_path / 'log'
    code = f'import time; time.sleep(1.5); {append(log, "finished")}'
    worker = make(step('one', code, stop_midway=stop_midway), step('two', append(log, 'two')))
    assert worker.take()
    threading.Timer(0.5, worker.stop).start()
    worker.once()
    time.sleep(1.5)
    assert (log.read_text() if log.exists() else '') == ('' if stop_midway else 'finished\n')
    worker.lock.drop()


def test_a_step_sees_only_its_own_credentials(tmp_path, monkeypatch):
    monkeypatch.setenv('HERALD_APP_PASSWORD', 'x')
    monkeypatch.setenv('AUDD_API_TOKEN', 'x')
    out = tmp_path / 'env'
    worker = make(
        step('scan', f"import os; open({str(out)!r}, 'w').write(' '.join(os.environ))", env=('AUDD_API_TOKEN',))
    )
    assert worker.take()
    assert worker.once() == []
    seen = out.read_text().split()
    assert 'AUDD_API_TOKEN' in seen and 'HERALD_APP_PASSWORD' not in seen
    worker.lock.drop()


def test_a_pooled_host_is_refused():
    with pytest.raises(SystemExit, match='direct'):
        w.Lock('postgresql://u:p@ep-x-pooler.us-west-2.aws.neon.tech/db')


def test_hold_waits_and_passes_the_exit_code_on():
    env = {**os.environ, 'DATABASE_URL': URL}
    hold = [sys.executable, w.__file__, 'hold', '--']
    assert subprocess.run([*hold, 'true'], env=env, check=False).returncode == 0
    assert subprocess.run([*hold, 'false'], env=env, check=False).returncode == 1
