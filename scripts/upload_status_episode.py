#!/usr/bin/env python3
"""Publish a status podcast episode as plyr.fm, straight to its PDS.

The episode is an `fm.plyr.track` record in plyr.fm's own repo on
pds.plyr.fm, with the audio as the record's blob. next indexes it from the
firehose like any other upload. Nothing here talks to legacy prod's api, so
it keeps working after api.plyr.fm moves to next.

    uv run scripts/upload_status_episode.py update.wav [--title T] [--description-file F] [--delete-rkey R]

env: PLYR_FM_APP_PASSWORD (required), PLYR_FM_PDS (default https://pds.plyr.fm),
PLYR_FM_HANDLE (default plyr.fm).
"""
# /// script
# requires-python = ">=3.11"
# dependencies = ["httpx>=0.27"]
# ///

import argparse
import os
import sys
import wave
from datetime import UTC, datetime
from pathlib import Path

import httpx

COLLECTION = "fm.plyr.track"
# next's indexer refuses longer descriptions (track_record.zig)
DESCRIPTION_MAX_BYTES = 5000
# and audio blobs over 100 MiB
BLOB_MAX_BYTES = 100 * 1024 * 1024


def title_for(existing: list[str], now: datetime) -> str:
    """`plyr.fm update - December 01, 2026`, numbered when today already has one."""
    base = f"plyr.fm update - {now:%B %d, %Y}"
    today = sum(1 for t in existing if t == base or t.startswith(base + " (#"))
    return base if today == 0 else f"{base} (#{today + 1})"


def fit_description(text: str, limit: int = DESCRIPTION_MAX_BYTES) -> str:
    """The whole transcript when it fits; otherwise cut at a paragraph (or
    line, or word) boundary under the limit, with an ellipsis."""
    text = text.strip()
    if len(text.encode()) <= limit:
        return text
    room = limit - len("\n…".encode())
    cut = text.encode()[:room].decode(errors="ignore")
    for sep in ("\n\n", "\n", " "):
        at = cut.rfind(sep)
        if at > room // 2:
            cut = cut[:at]
            break
    return cut.rstrip() + "\n…"


def wav_seconds(data: bytes) -> int | None:
    import io

    try:
        with wave.open(io.BytesIO(data)) as reader:
            return round(reader.getnframes() / reader.getframerate())
    except (wave.Error, EOFError, ZeroDivisionError):
        return None


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("audio", type=Path)
    parser.add_argument("--title")
    parser.add_argument("--album", default=None, help="default: the current year")
    parser.add_argument(
        "--tag", action="append", dest="tags", help="repeatable; default: ai"
    )
    parser.add_argument("--description-file", type=Path)
    parser.add_argument(
        "--delete-rkey", help="delete this earlier episode record first"
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="sign in and print the record, write nothing",
    )
    args = parser.parse_args()

    password = os.environ.get("PLYR_FM_APP_PASSWORD")
    if not password:
        sys.exit("PLYR_FM_APP_PASSWORD is not set")
    pds = os.environ.get("PLYR_FM_PDS", "https://pds.plyr.fm").rstrip("/")
    handle = os.environ.get("PLYR_FM_HANDLE", "plyr.fm")

    audio = args.audio.read_bytes()
    if args.audio.suffix.lower() != ".wav" or wav_seconds(audio) is None:
        sys.exit(f"{args.audio} is not a WAV file")
    if len(audio) > BLOB_MAX_BYTES:
        sys.exit(f"{args.audio} is {len(audio)} bytes, over next's 100 MiB audio limit")

    http = httpx.Client(
        base_url=pds, timeout=120, headers={"user-agent": "plyr.fm-status-podcast/1.0"}
    )
    session = http.post(
        "/xrpc/com.atproto.server.createSession",
        json={"identifier": handle, "password": password},
    )
    session.raise_for_status()
    did, token = session.json()["did"], session.json()["accessJwt"]
    auth = {"authorization": f"Bearer {token}"}

    now = datetime.now(UTC)
    title = args.title
    if not title:
        page = http.get(
            "/xrpc/com.atproto.repo.listRecords",
            params={"repo": did, "collection": COLLECTION, "limit": 100},
        )
        page.raise_for_status()
        title = title_for(
            [r["value"].get("title", "") for r in page.json().get("records", [])], now
        )

    record = {
        "$type": COLLECTION,
        "title": title,
        "artist": "plyr.fm",
        "album": args.album or f"{now:%Y}",
        "fileType": "wav",
        "duration": wav_seconds(audio),
        "tags": args.tags or ["ai"],
        "createdAt": now.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
    }
    if args.description_file and args.description_file.exists():
        record["description"] = fit_description(args.description_file.read_text())

    if args.dry_run:
        print(f"signed in as {did}; would publish {len(audio)} bytes as:")
        print({k: v for k, v in record.items() if k != "description"})
        return 0

    if args.delete_rkey:
        gone = http.post(
            "/xrpc/com.atproto.repo.deleteRecord",
            json={"repo": did, "collection": COLLECTION, "rkey": args.delete_rkey},
            headers=auth,
        )
        gone.raise_for_status()
        print(f"deleted {COLLECTION}/{args.delete_rkey}")

    blob = http.post(
        "/xrpc/com.atproto.repo.uploadBlob",
        content=audio,
        headers={**auth, "content-type": "audio/wav"},
    )
    blob.raise_for_status()
    record["audioBlob"] = blob.json()["blob"]
    created = http.post(
        "/xrpc/com.atproto.repo.createRecord",
        json={"repo": did, "collection": COLLECTION, "record": record},
        headers=auth,
    )
    created.raise_for_status()
    print(f"published {title!r}: {created.json()['uri']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
