"""Keep the stateless API Machines near their us-west-2 database.

Any number of them may run in the region. Only a lone Machine outside it is
moved; anything else elsewhere is left for a person to sort out."""

from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

APP = "plyr-api-zig-canary"
REGION = "sjc"
REPO_DID = "did:plc:57rt2keveaeka644peo7xulb"  # tangled.org/plyr.fm/plyr.fm
CONFIG = Path(__file__).resolve().parents[1] / "fly.canary.toml"
Runner = Callable[[list[str]], str]


class PlacementError(RuntimeError):
    """The current Machine topology cannot be changed safely."""


@dataclass(frozen=True)
class Machine:
    id: str
    name: str
    region: str
    state: str
    ready: bool
    configuration: str
    image_digest: str | None


def _diagnostic(stderr: str | bytes | None) -> str:
    message = (
        stderr.decode(errors="replace")
        if isinstance(stderr, bytes)
        else stderr or "no stderr"
    )
    token = os.environ.get("FLY_API_TOKEN", "")
    if token:
        message = message.replace(token, "[redacted]")
        if token.startswith(("FlyV1 ", "Bearer ")) and token.split(" ", 1)[1]:
            message = message.replace(token.split(" ", 1)[1], "[redacted]")
    return message.strip()[-4000:]


def _system_run(arguments: list[str]) -> str:
    command = " ".join(arguments[:3])
    try:
        result = subprocess.run(
            arguments,
            check=True,
            text=True,
            capture_output=True,
            timeout=180 if arguments[1:3] == ["machine", "clone"] else 30,
        )
    except subprocess.CalledProcessError as error:
        raise PlacementError(
            f"{command} exited {error.returncode}: {_diagnostic(error.stderr)}"
        ) from None
    except subprocess.TimeoutExpired as error:
        raise PlacementError(
            f"{command} timed out: {_diagnostic(error.stderr)}"
        ) from None
    return result.stdout


def _ready(machine: dict[str, Any]) -> bool:
    checks = machine.get("checks")
    if not isinstance(checks, list) or not checks:
        return False
    if any(check.get("status") != "passing" for check in checks):
        return False
    for check in checks:
        try:
            output = json.loads(check.get("output", ""))
        except (ValueError, TypeError):
            continue
        if isinstance(output, dict) and output == {
            "status": "ready",
            "index": "reachable",
        }:
            return machine.get("state") == "started"
    return False


def _api_machines(runner: Runner) -> list[Machine]:
    inventory = json.loads(
        runner(["flyctl", "machines", "list", "--app", APP, "--json"])
    )
    if not isinstance(inventory, list):
        raise PlacementError("Machine inventory must be an array")
    machines: list[Machine] = []
    for item in inventory:
        if not isinstance(item, dict) or not isinstance(item.get("config"), dict):
            raise PlacementError("Machine inventory contains malformed configuration")
        config = item["config"]
        group = config.get("metadata", {}).get("fly_process_group")
        if group != "app":
            if config.get("services"):
                raise PlacementError("unexpected non-API Machine has public services")
            continue
        if config.get("env", {}).get("FLY_PROCESS_GROUP") != "app":
            raise PlacementError("API process-group metadata disagrees")
        if config.get("mounts"):
            raise PlacementError("refusing to relocate an API Machine with a volume")
        if not config.get("services"):
            raise PlacementError("API Machine has no service configuration")
        if any(
            not isinstance(item.get(key), str) or not item[key]
            for key in ("id", "name", "region", "state")
        ):
            raise PlacementError("API Machine identity is incomplete")
        machines.append(
            Machine(
                item["id"],
                item["name"],
                item["region"],
                item["state"],
                _ready(item),
                hashlib.sha256(
                    json.dumps(
                        {
                            key: (
                                config.get(key, "").split("@", 1)[0]
                                if key == "image"
                                else config.get(key)
                            )
                            for key in (
                                "image",
                                "env",
                                "services",
                                "guest",
                                "init",
                                "restart",
                            )
                        },
                        sort_keys=True,
                    ).encode()
                ).hexdigest(),
                item.get("image_ref", {}).get("digest"),
            )
        )
    return machines


def _pair(
    machines: list[Machine], source: Machine, name: str, *, verify_target: bool = True
) -> Machine:
    originals = [machine for machine in machines if machine.id == source.id]
    targets = [machine for machine in machines if machine.name == name]
    if len(machines) != 2 or len(originals) != 1 or len(targets) != 1:
        raise PlacementError("expected only the original API and its exact replacement")
    target = targets[0]
    if (
        originals[0].region != source.region
        or target.id == source.id
        or target.region != REGION
    ):
        raise PlacementError("API replacement identity or region changed")
    if originals[0].configuration != source.configuration or (
        verify_target and target.configuration != source.configuration
    ):
        raise PlacementError(
            "replacement must preserve the deployed image and runtime configuration"
        )
    if (
        verify_target
        and target.ready
        and source.image_digest
        and target.image_digest != source.image_digest
    ):
        raise PlacementError(
            "replacement image digest differs from the deployed source"
        )
    return target


def _rollback(runner: Runner, source: Machine, name: str) -> None:
    machines = _api_machines(runner)
    candidates = [machine for machine in machines if machine.name == name]
    if not candidates:
        return
    target = _pair(machines, source, name, verify_target=False)
    runner(["flyctl", "machine", "destroy", target.id, "--app", APP, "--force"])
    print("removed failed replacement; original API retained")


def _require_active_region(runner: Runner) -> None:
    regions = json.loads(runner(["flyctl", "platform", "regions", "--json"]))
    if not isinstance(regions, list):
        raise PlacementError("Fly region inventory must be an array")
    target = [
        region
        for region in regions
        if isinstance(region, dict) and region.get("code") == REGION
    ]
    if len(target) != 1 or target[0].get("deprecated") is not False:
        raise PlacementError(f"target region {REGION} is not an active Fly region")
    if not target[0].get("capacity"):
        raise PlacementError(f"target region {REGION} reports no capacity")


def ensure_next_api(
    name: str,
    runner: Runner = _system_run,
    *,
    now: Callable[[], float] = time.monotonic,
    sleep: Callable[[float], None] = time.sleep,
    health_timeout: float = 90,
) -> None:
    if not re.fullmatch(r"next-api-sjc-[a-z0-9]+", name):
        raise PlacementError("replacement name must identify the CI run")
    machines = _api_machines(runner)
    if not machines:
        raise PlacementError("no API Machine is running")
    if all(machine.region == REGION for machine in machines):
        print(f"{len(machines)} API Machine(s), all in {REGION}; no changes")
        return
    if len(machines) != 1:
        raise PlacementError(f"several API Machines, not all in {REGION}")
    source = machines[0]
    if source.name == name:
        raise PlacementError("replacement name already belongs to the source")
    _require_active_region(runner)
    print(f"Cloning API {source.id} from {source.region} to {REGION}")
    try:
        runner(
            [
                "flyctl",
                "machine",
                "clone",
                source.id,
                "--app",
                APP,
                "--config",
                str(CONFIG),
                "--region",
                REGION,
                "--name",
                name,
            ]
        )
        deadline = now() + health_timeout
        while True:
            target = _pair(_api_machines(runner), source, name)
            if target.ready:
                break
            if now() >= deadline:
                raise PlacementError(
                    "replacement did not pass its own database readiness check"
                )
            sleep(2)
    except Exception:
        _rollback(runner, source, name)
        raise

    target = _pair(_api_machines(runner), source, name)
    if not target.ready:
        _rollback(runner, source, name)
        raise PlacementError("replacement lost readiness before retirement")
    print(f"Replacement API {target.id} is ready; retiring {source.id}")
    runner(["flyctl", "machine", "destroy", source.id, "--app", APP, "--force"])
    remaining = _api_machines(runner)
    if (
        len(remaining) != 1
        or remaining[0].id != target.id
        or remaining[0].region != REGION
    ):
        raise PlacementError("retirement did not leave exactly the replacement API")
    print(f"API relocated to {REGION}")


def main() -> None:
    if (
        os.environ.get("CI") != "true"
        or os.environ.get("TANGLED_REPO_REPO_DID") != REPO_DID
        or os.environ.get("TANGLED_REF") != "refs/heads/main"
    ):
        raise PlacementError(
            "API relocation runs only in this repository's main-branch CI"
        )
    ensure_next_api(f"next-api-sjc-{os.environ.get('TANGLED_PIPELINE_ID', '')}")


if __name__ == "__main__":
    main()
