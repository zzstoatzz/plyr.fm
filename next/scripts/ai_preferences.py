"""what an artist said about AI using their work, read from their own account.

`community.lexicon.preference.ai` is the shared record Blacksky and Northsky
already write (lexicon-community, merged April 2026). one record at key `self`
holds the account-wide default; records at other keys narrow it to one app
(`#entityScope`) or one kind of record (`#collectionScope`). each category is
allow, deny, or left out, and left out means the app decides.

plyr.fm builds audio embeddings for the atlas, so `embedding` is the category
it honors here. the most specific record that states a value wins: an
override naming plyr.fm, then one for `fm.plyr.track`, then the default.
"""

from collections.abc import Iterable

import httpx
import psycopg

COLLECTION = "community.lexicon.preference.ai"


def resolve(
    records: Iterable[dict],
    category: str,
    entities: set[str],
    collection: str,
) -> bool | None:
    """the stated allow/deny for one category, or None when nothing says."""
    by_tier: dict[int, bool] = {}
    for record in records:
        scope = record.get("scope") or {}
        kind = (scope.get("$type") or "").rsplit("#", 1)[-1]
        if kind == "entityScope" and scope.get("entity") in entities:
            tier = 0
        elif kind == "collectionScope" and scope.get("collection") == collection:
            tier = 1
        elif kind == "globalScope":
            tier = 2
        else:
            continue
        preference = (record.get("preferences") or {}).get(category)
        if isinstance(preference, dict) and isinstance(preference.get("allow"), bool):
            by_tier.setdefault(tier, preference["allow"])
    for tier in sorted(by_tier):
        return by_tier[tier]
    return None


def pds_endpoint(client: httpx.Client, did: str) -> str | None:
    if did.startswith("did:plc:"):
        url = f"https://plc.directory/{did}"
    elif did.startswith("did:web:"):
        url = f"https://{did.removeprefix('did:web:')}/.well-known/did.json"
    else:
        return None
    resp = client.get(url)
    resp.raise_for_status()
    for service in resp.json().get("service") or []:
        if service.get("id", "").endswith("#atproto_pds"):
            endpoint = service.get("serviceEndpoint")
            if isinstance(endpoint, str) and endpoint.startswith("https://"):
                return endpoint.rstrip("/")
    return None


def load_records(client: httpx.Client, did: str) -> list[dict]:
    """every AI preference record in the account, straight from its PDS."""
    endpoint = pds_endpoint(client, did)
    if not endpoint:
        return []
    records: list[dict] = []
    cursor = None
    while True:
        params = {"repo": did, "collection": COLLECTION, "limit": 100}
        if cursor:
            params["cursor"] = cursor
        resp = client.get(
            f"{endpoint}/xrpc/com.atproto.repo.listRecords", params=params
        )
        resp.raise_for_status()
        page = resp.json()
        records.extend(
            item["value"]
            for item in page.get("records") or []
            if isinstance(item.get("value"), dict)
        )
        cursor = page.get("cursor")
        if not cursor or not page.get("records"):
            return records


def embedding_denied(
    client: httpx.Client, dids: Iterable[str], entities: set[str], collection: str
) -> tuple[set[str], set[str]]:
    """(artists who said no to embedding, artists whose account couldn't be read)."""
    denied: set[str] = set()
    unread: set[str] = set()
    for did in sorted(set(dids)):
        try:
            records = load_records(client, did)
        except (httpx.HTTPError, ValueError):
            unread.add(did)
            continue
        if resolve(records, "embedding", entities, collection) is False:
            denied.add(did)
    return denied, unread


def drop_denied(
    client: httpx.Client,
    conn: psycopg.Connection,
    corpus: dict[str, dict],
    settings,
    dry_run: bool,
) -> dict[str, dict]:
    """the corpus without artists who said no to embedding; their stored vectors go too."""
    print("reading artists' AI preferences...", flush=True)
    host = httpx.URL(settings.api_origin).host
    denied, unread = embedding_denied(
        client,
        (t["artist_did"] for t in corpus.values()),
        {"plyr.fm", host, f"did:web:{host}"},
        f"{settings.track_namespace}.track",
    )
    if unread:
        print(
            f"  {len(unread)} artists' accounts couldn't be read; keeping their tracks",
            flush=True,
        )
    if not denied:
        return corpus
    kept = {k: t for k, t in corpus.items() if t["artist_did"] not in denied}
    print(
        f"  {len(denied)} artists said no to embedding: {len(corpus) - len(kept)} tracks left off",
        flush=True,
    )
    if not dry_run:
        with conn.cursor() as cur:
            # a record uri is at://<did>/<collection>/<rkey>
            cur.execute(
                "DELETE FROM plyr_index.track_embeddings WHERE split_part(record_uri, '/', 3) = ANY(%s)",
                (sorted(denied),),
            )
            if cur.rowcount:
                print(f"  forgot {cur.rowcount} stored vectors", flush=True)
        conn.commit()
    return kept
