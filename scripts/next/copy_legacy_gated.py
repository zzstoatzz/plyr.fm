#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = ["asyncpg", "boto3"]
# ///
"""copy the audio of tracks gated on the old plyr.fm into next's audio bucket, once.

next shows these tracks to nobody until their artist's own session moves each
one into a space on the artist's PDS (core/publishing/legacy-gated.ts). that
move reads the file from `legacy-gated/<did>/<rkey>` in plyr-next-audio, served
only to the artist (services/audio/src/legacy-gated.ts). after this has run,
next never reads the old buckets.

reads the old buckets with prod's R2 keys; writes next's bucket (another
Cloudflare account) through the R2 API with the token that deploys next's
audio worker, like next/backend/scripts/copy_legacy_private_audio.

idempotent: a key already in plyr-next-audio is left alone.

usage:
    uv run scripts/next/copy_legacy_gated.py            # copy
    uv run scripts/next/copy_legacy_gated.py --dry-run  # list what it would copy

env: NEON_DATABASE_URL_PRD, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, R2_ENDPOINT_URL,
     CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN
"""

import asyncio
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

import asyncpg
import boto3
from botocore.exceptions import ClientError

SOURCES = ["audio-private-prod", "audio-prod"]
DEST = "plyr-next-audio"
# what a track can keep on a PDS; a bigger original falls back to the smaller copy
PDS_LIMIT = 104_857_600
TYPES = {
    "mp3": "audio/mpeg",
    "m4a": "audio/mp4",
    "mp4": "audio/mp4",
    "aac": "audio/aac",
    "wav": "audio/wav",
    "flac": "audio/flac",
    "ogg": "audio/ogg",
    "opus": "audio/opus",
    "aiff": "audio/aiff",
    "aif": "audio/aiff",
    "webm": "audio/webm",
}


class Next:
    """plyr-next-audio through Cloudflare's R2 API."""

    def __init__(self) -> None:
        account = os.environ["CLOUDFLARE_ACCOUNT_ID"]
        self.base = (
            f"https://api.cloudflare.com/client/v4/accounts/{account}/r2/buckets/{DEST}"
        )
        self.token = os.environ["CLOUDFLARE_API_TOKEN"]

    def _call(self, method: str, path: str, data=None, content_type=None) -> dict:
        headers = {"authorization": f"Bearer {self.token}"}
        if content_type:
            headers["content-type"] = content_type
        request = urllib.request.Request(
            self.base + path, data=data, method=method, headers=headers
        )
        try:
            with urllib.request.urlopen(request, timeout=300) as response:
                return json.loads(response.read() or b"{}")
        except urllib.error.HTTPError as error:
            raise RuntimeError(
                f"r2 api {method} {path} answered {error.code}"
            ) from None

    def keys(self) -> set[str]:
        found: set[str] = set()
        cursor = ""
        while True:
            query = {"prefix": "legacy-gated/", "per_page": "1000"}
            if cursor:
                query["cursor"] = cursor
            body = self._call("GET", "/objects?" + urllib.parse.urlencode(query))
            found.update(item["key"] for item in body.get("result") or [])
            cursor = (body.get("result_info") or {}).get("cursor") or ""
            if not cursor:
                return found

    def put(self, key: str, data: bytes, content_type: str) -> None:
        self._call(
            "PUT", "/objects/" + urllib.parse.quote(key, safe="/"), data, content_type
        )


def head(s3, bucket: str, key: str) -> int | None:
    try:
        return s3.head_object(Bucket=bucket, Key=key)["ContentLength"]
    except ClientError as error:
        if error.response.get("Error", {}).get("Code") in (
            "404",
            "NoSuchKey",
            "NotFound",
        ):
            return None
        raise


def source(s3, row) -> tuple[str, str, str, int] | None:
    """(bucket, key, extension, size) of the best copy: the original when it fits on a PDS, else the served file"""
    found = []
    for file_id, ext in (
        (row["original_file_id"], row["original_file_type"]),
        (row["file_id"], row["file_type"]),
    ):
        if not file_id or not ext:
            continue
        ext = ext.lower().lstrip(".")
        for bucket in SOURCES:
            size = head(s3, bucket, f"audio/{file_id}.{ext}")
            if size:
                found.append((bucket, f"audio/{file_id}.{ext}", ext, size))
                break
    fits = [item for item in found if item[3] <= PDS_LIMIT]
    return (fits or found or [None])[0]


async def main(dry_run: bool) -> int:
    dsn = os.environ["NEON_DATABASE_URL_PRD"].replace(
        "postgresql+asyncpg://", "postgresql://", 1
    )
    db = await asyncpg.connect(dsn)
    rows = await db.fetch(
        """select id, atproto_record_uri, file_id, file_type, original_file_id, original_file_type
           from tracks where support_gate is not null and atproto_record_uri like 'at://%'"""
    )
    await db.close()
    s3 = boto3.client(
        "s3", endpoint_url=os.environ["R2_ENDPOINT_URL"], region_name="auto"
    )
    next_bucket = Next()
    try:
        existing = next_bucket.keys()
    except RuntimeError as error:  # listing is only a shortcut: a put overwrites
        print(f"could not list next's bucket ({error}); copying everything")
        existing = set()
    copied = present = missing = big = failed = 0
    total = 0
    for row in rows:
        did, _collection, rkey = row["atproto_record_uri"][5:].split("/")
        dest = f"legacy-gated/{did}/{rkey}"
        if dest in existing:
            present += 1
            continue
        found = source(s3, row)
        if not found:
            missing += 1
            print(f"no audio for track {row['id']} ({row['atproto_record_uri']})")
            continue
        bucket, key, ext, size = found
        big += size > PDS_LIMIT
        total += size
        print(
            f"{'would copy' if dry_run else 'copy'} {bucket}/{key} -> {dest} ({size} bytes)"
        )
        if not dry_run:
            data = s3.get_object(Bucket=bucket, Key=key)["Body"].read()
            try:
                next_bucket.put(dest, data, TYPES.get(ext, "application/octet-stream"))
            except RuntimeError as error:
                failed += 1
                print(f"could not copy track {row['id']}: {error}")
                continue
        copied += 1
    print(
        f"gated tracks {len(rows)}: copied {copied} ({total} bytes), already there {present}, no audio {missing}, over the PDS limit {big}, failed {failed}"
    )
    return 1 if failed or (missing and not copied and not present) else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main("--dry-run" in sys.argv)))
