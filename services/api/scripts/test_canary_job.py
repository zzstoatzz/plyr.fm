import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("canary_job")
FAKE = r"""
import json, os, pathlib, sys, time
p = pathlib.Path(os.environ['FAKE_STATE'])
s = json.loads(p.read_text())
a = sys.argv[1:]
def save():
    # replace atomically so a concurrent reader never sees a truncated file
    t = p.with_name(f'{p.name}.{os.getpid()}')
    t.write_text(json.dumps(s))
    os.replace(t, p)
if pathlib.Path(sys.argv[0]).name == 'curl':
    print(json.dumps({'events':[{'type':'exit','request':{'exit_event':{'exit_code':s.get('exit',0)}}}]}))
elif a[:2] == ['machine','run']:
    name = a[a.index('--name')+1]
    s['run_args'] = a
    s['run_env'] = [a[i+1] for i, v in enumerate(a) if v == '--env']
    s['machines'].append({'id':'abc123','name':name,'state':s.get('state','stopped'),'config':{'metadata':{'purpose':a[a.index('--metadata')+1].split('=')[1]}}})
    save()
    print(os.environ['FLY_API_TOKEN'], flush=True)
    if s.get('create_fail'): sys.exit(17)
    print('Machine ID: abc123', flush=True)
elif a[:2] == ['machines','list']:
    if s.get('list_fail'): sys.exit(18)
    print(json.dumps(s['machines']))
elif a[:2] == ['machine','destroy']:
    s.setdefault('destroyed',[]).append(a[2])
    if not s.get('destroy_fail'): s['machines'] = [m for m in s['machines'] if m['id'] != a[2]]
    save()
    sys.exit(1 if s.get('destroy_fail') else 0)
elif a[0] == 'logs':
    print('worker logs')
else: sys.exit(99)
"""


class CanaryJobTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.state = root / "state.json"
        self.state.write_text(json.dumps({"machines": []}))
        for name in ("flyctl", "curl"):
            executable = root / name
            executable.write_text(f"#!{sys.executable}\n" + FAKE)
            executable.chmod(0o700)
        self.env = dict(
            os.environ,
            PATH=f"{root}:{os.environ['PATH']}",
            FAKE_STATE=str(self.state),
            CI="true",
            TANGLED_REPO_REPO_DID="did:plc:57rt2keveaeka644peo7xulb",
            TANGLED_REF="refs/heads/main",
            TANGLED_PIPELINE_ID="3n5a2profeo22",
            TANGLED_SHA="a" * 40,
            FLY_API_TOKEN="fixture-token",
            CANARY_JOB_TIMEOUT_SECONDS="1",
            CANARY_JOB_POLL_SECONDS="1",
        )

    def configure(self, **values: object) -> None:
        state = json.loads(self.state.read_text())
        state.update(values)
        self.state.write_text(json.dumps(state))

    def run_script(self, *args: str, job: str = "reconcile") -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [str(SCRIPT), job, *args],
            env=self.env,
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )

    def assert_removed(self) -> None:
        state = json.loads(self.state.read_text())
        self.assertEqual(state["machines"], [])
        self.assertEqual(state["destroyed"], ["abc123"])

    def test_success_cleans_up_and_redacts(self) -> None:
        result = self.run_script()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("fixture-token", result.stdout + result.stderr)
        self.assert_removed()

    def test_reconciler_gets_the_canary_oauth_client(self) -> None:
        # the api config refuses the inherited signing key without these
        self.assertEqual(self.run_script().returncode, 0)
        env = json.loads(self.state.read_text())["run_env"]
        toml = SCRIPT.parent.parent.joinpath("fly.canary.toml").read_text()
        for key in ("OAUTH_CONFIDENTIAL_CLIENT_ID", "OAUTH_SIGNER_ORIGIN"):
            value = next(e for e in env if e.startswith(f"{key}="))
            self.assertIn(f'{key} = "{value.split("=", 1)[1]}"', toml)

    def test_database_job_brings_its_files_and_no_login(self) -> None:
        self.assertEqual(self.run_script(job="database").returncode, 0)
        self.assert_removed()
        state = json.loads(self.state.read_text())
        self.assertEqual(state["run_env"], [])
        args = state["run_args"]
        local = args[args.index("--file-local") + 1]
        self.assertTrue(local.startswith("/database.tgz=/tmp/next-database."))
        self.assertFalse(Path(local.split("=", 1)[1]).exists())
        self.assertIn('DATABASE_URL="$WORKER_DATABASE_URL"', args[-1])

    def test_unknown_job_is_refused(self) -> None:
        self.assertEqual(self.run_script(job="other").returncode, 64)

    def test_worker_failure_preserves_exit(self) -> None:
        self.configure(exit=7)
        self.assertEqual(self.run_script().returncode, 7)
        self.assert_removed()

    def test_timeout_cleans_up(self) -> None:
        self.configure(state="started")
        self.assertEqual(self.run_script().returncode, 124)
        self.assert_removed()

    def test_creation_failure_recovers_owned_machine(self) -> None:
        self.configure(create_fail=True)
        self.assertEqual(self.run_script().returncode, 17)
        self.assert_removed()

    def test_signal_cleans_up(self) -> None:
        self.configure(state="started")
        self.env["CANARY_JOB_TIMEOUT_SECONDS"] = "30"
        process = subprocess.Popen(
            [str(SCRIPT), "reconcile"],
            env=self.env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        try:
            deadline = time.monotonic() + 5
            while not json.loads(self.state.read_text())["machines"]:
                self.assertLess(time.monotonic(), deadline)
                time.sleep(0.02)
            process.send_signal(signal.SIGTERM)
            process.communicate(timeout=10)
            self.assertEqual(process.returncode, 143)
            self.assert_removed()
        finally:
            if process.poll() is None:
                process.kill()
                process.communicate()

    def test_cleanup_failure_does_not_replace_worker_failure(self) -> None:
        self.configure(exit=7, destroy_fail=True)
        result = self.run_script()
        self.assertEqual(result.returncode, 7)
        self.assertIn("cleanup failed", result.stderr)

    def test_cleanup_only_does_not_touch_unrelated_machine(self) -> None:
        owned = {
            "id": "abc123",
            "name": "next-reconcile-3n5a2profeo22",
            "config": {"metadata": {"purpose": "zig-catalog-reconciliation"}},
        }
        unrelated = {"id": "def456", "name": "other", "config": {"metadata": {}}}
        self.configure(machines=[owned, unrelated])
        self.assertEqual(self.run_script("--cleanup-only").returncode, 0)
        state = json.loads(self.state.read_text())
        self.assertEqual(state["machines"], [unrelated])
        self.assertEqual(state["destroyed"], ["abc123"])

    def test_cleanup_inventory_failure_is_not_success(self) -> None:
        self.configure(list_fail=True)
        result = self.run_script("--cleanup-only")
        self.assertEqual(result.returncode, 1)
        self.assertIn("cleanup failed", result.stderr)

    def test_outside_ci_does_not_create_machine(self) -> None:
        self.env["TANGLED_REF"] = "refs/heads/other"
        self.assertEqual(self.run_script().returncode, 64)
        self.assertEqual(json.loads(self.state.read_text())["machines"], [])


if __name__ == "__main__":
    unittest.main()
