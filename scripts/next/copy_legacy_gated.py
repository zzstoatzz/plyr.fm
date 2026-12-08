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

idempotent: a key already in plyr-next-audio is left alone.

usage:
    uv run scripts/next/copy_legacy_gated.py            # copy
    uv run scripts/next/copy_legacy_gated.py --dry-run  # list what it would copy

env: NEON_DATABASE_URL_PRD, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, R2_ENDPOINT_URL
"""

import asyncio
import os
import sys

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
    copied = present = missing = big = 0
    total = 0
    for row in rows:
        did, _collection, rkey = row["atproto_record_uri"][5:].split("/")
        dest = f"legacy-gated/{did}/{rkey}"
        if head(s3, DEST, dest) is not None:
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
            s3.copy_object(
                Bucket=DEST,
                Key=dest,
                CopySource={"Bucket": bucket, "Key": key},
                MetadataDirective="REPLACE",
                ContentType=TYPES.get(ext, "application/octet-stream"),
                Metadata={"file-type": ext, "legacy-track-id": str(row["id"])},
            )
        copied += 1
    print(
        f"gated tracks {len(rows)}: copied {copied} ({total} bytes), already there {present}, no audio {missing}, over the PDS limit {big}"
    )
    return 1 if missing and not copied and not present else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main("--dry-run" in sys.argv)))
