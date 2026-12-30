"""plyr.fm storage: for audio a browser can't play as it is.

storage keeps the file it is sent and makes a 320k mp3 to play. it is tied to
one record key, picked before the upload, and only serves the audio once the
record at that key names it. the steps are in docs.plyr.fm/developers/uploads.
"""

from __future__ import annotations

import math
import re
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx

from plyrfm._internal.core import WAIT, Core, Op, PlyrError, check

AUDIENCE = "did:web:api.plyr.fm#plyr_jams"
AUTHORIZE = "fm.plyr.upload.authorize"
RECIPE = "mp3-320k-44100-v1"
MAX_BYTES = 1_610_612_736
MIB = 1024 * 1024
ATTEMPTS = 4
POLL_SECONDS = 3
# an mp3 of the longest file takes minutes; past this something is stuck
READY_SECONDS = 20 * 60


def flac_seconds(head: bytes) -> float:
    """how long a FLAC plays, from the STREAMINFO block every one starts with."""
    if len(head) < 26 or head[:4] != b"fLaC" or head[4] & 0x7F != 0:
        raise ValueError("not a FLAC file")
    packed = int.from_bytes(head[18:26])
    rate, samples = packed >> 44, packed & ((1 << 36) - 1)
    return samples / rate if rate else 0.0


def mp3_budget(size: int, seconds: float) -> int:
    """the most bytes the mp3 may take, worked out as the app does."""
    guess = math.ceil(seconds * 40_000 * 1.1) if seconds else size
    return max(MIB, min(2 * MAX_BYTES - size, guess + 4 * MIB))


@dataclass
class StoredUpload:
    core: Core
    path: Path
    uri: str
    content_type: str
    file_type: str
    seconds: float
    size: int
    id: str = field(default_factory=lambda: str(uuid.uuid4()))
    _url: str = ""
    _capability: str = ""
    _expires: float = 0

    def _authorize(self) -> Op[None]:
        token = yield from self.core.repo(
            "GET",
            "com.atproto.server.getServiceAuth",
            params={"aud": AUDIENCE, "lxm": AUTHORIZE},
        )
        response = yield httpx.Request(
            "POST",
            f"{self.core.settings.uploads_url.rstrip('/')}/v1/uploads/authorize",
            headers=self.core.headers,
            json={
                "serviceToken": token["token"],
                "uploadId": self.id,
                "recordUri": self.uri,
                "sizeBytes": self.size,
                "contentType": self.content_type,
                "fileType": self.file_type,
                "visibility": "public",
                "downloadPolicy": "open",
                "processing": {
                    "recipe": RECIPE,
                    "outputBudget": mp3_budget(self.size, self.seconds),
                },
            },
        )
        try:
            body = check(response)
        except PlyrError as e:
            if e.error == "TermsRequired":
                raise PlyrError(
                    e.status, e.error, "accept plyr.fm's terms once at plyr.fm, then upload again"
                ) from None
            raise
        url = body["uploadUrl"]
        if not re.fullmatch(rf"https://[^/@?#]+/v1/uploads/[a-f0-9]{{64}}/{self.id}", url):
            raise RuntimeError("plyr.fm storage answered with an address that isn't this upload's")
        self._url, self._capability = url, body["capability"]
        self._expires = body["expiresAt"] / 1000

    def _call(
        self, method: str, suffix: str = "", *, content: bytes | None = None, wait: float = 0
    ) -> Op[Any]:
        """one step, tried again after a hiccup. every step is safe to repeat."""
        for attempt in range(1, ATTEMPTS + 1):
            try:
                if self._expires < time.time() + 30:
                    yield from self._authorize()
                headers = {
                    **self.core.headers,
                    "authorization": f"Bearer {self._capability}",
                }
                if content is not None:
                    headers["content-type"] = self.content_type
                response = yield httpx.Request(
                    method,
                    self._url + suffix,
                    content=content,
                    headers=headers,
                    extensions={WAIT: wait if attempt == 1 else 2 ** (attempt - 1)},
                )
                return check(response)
            except httpx.TransportError:
                if attempt == ATTEMPTS:
                    raise
            except PlyrError as e:
                if attempt == ATTEMPTS or (e.status < 500 and e.status not in (403, 409, 429)):
                    raise
                if e.status == 403:
                    if e.error == "TermsRequired":
                        raise
                    self._expires = 0
        raise AssertionError("unreachable")

    def send(self) -> Op[tuple[str, int]]:
        """store the file; the address that will play it, and its length in seconds."""
        status = yield from self._call("POST")
        step = status["partSizeBytes"]
        with self.path.open("rb") as f:
            for number in range(1, status["partCount"] + 1):
                yield from self._call("PUT", f"/parts/{number}", content=f.read(step))
        status = yield from self._call("POST", "/finish")
        deadline = time.monotonic() + READY_SECONDS
        while status["state"] != "complete":
            if status["state"] not in ("completing", "processing") or status.get(
                "recoveryRequired"
            ):
                why = status.get("processingFailure") or status["state"]
                raise RuntimeError(f"plyr.fm couldn't convert {self.path.name} ({why})")
            if time.monotonic() > deadline:
                raise RuntimeError(f"plyr.fm is still converting {self.path.name}. try again later")
            status = yield from self._call("GET", wait=POLL_SECONDS)
        return status["audioUrl"], status["rendition"]["duration"]

    def activate(self) -> Op[None]:
        """let the audio play, once storage has seen the record that names it.

        storage also checks by itself for a while, so a record that is already
        written is never reported as a failed upload.
        """
        try:
            for attempt in range(10):
                wait = POLL_SECONDS if attempt else 0
                status = yield from self._call("POST", "/activate", wait=wait)
                if status["state"] == "published":
                    return
        except (httpx.TransportError, PlyrError):
            return

    def cancel(self) -> Op[None]:
        """give the space back; an account can only have two unfinished uploads."""
        if not self._url:
            return
        try:
            yield httpx.Request(
                "DELETE",
                self._url,
                headers={**self.core.headers, "authorization": f"Bearer {self._capability}"},
            )
        except httpx.TransportError:
            return
