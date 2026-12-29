# Private tracks on an owner’s PDS

This is the contract for the Python client and for ports. [owner-track.json](owner-track.json)
is an executable fixture. The audio string is literal UTF-8 test bytes and the
cover is a PNG in base64. Compare decoded JSON objects, preserving array order and scalar types.
The fixture covers a new space. The Python runner is in
[tests/test_spaces.py](../tests/test_spaces.py).

## Authority and addresses

Resolve a handle to a DID and discover its PDS and authorization server.
Use AT Protocol OAuth with PKCE, PAR, a loopback callback, and DPoP. Verify the
authorized subject against the requested account. Use the session's HTTPS PDS.
Never follow redirects on authenticated XRPC or attach credentials to appview
traffic. Sign each attempt, handling nonce challenges and token rotation inside
the OAuth client. An app password cannot authorize these operations.

Read scope for the production namespace

```text
atproto space:fm.plyr.privateMedia?authority=self&skey=self&collection=fm.plyr.track&action=read
```

To write, append `&action=create&manage=create` to the space scope and request
`blob:audio/* blob:image/*`. No public repository writes, membership changes,
deletion, or token persistence are needed.

| Name | Shape |
| --- | --- |
| Space at the wire boundary | `at:space/{authority}/{spaceType}/self` |
| Space in plyr.fm | `at://{authority}/space/{spaceType}/self` |
| Record suffix in either form | `/{repo}/{collection}/{rkey}` |

Authority controls policy. Repo identifies the writer. Both MUST equal the
authorized DID for this operation. The fixture gives the production collection
and type. A private record has no public track URL.

## Operations

Every method below has the prefix `/xrpc/com.atproto.`. Queries are GET with
URL-encoded parameters. Procedures are POST with JSON except for uploadBlob.

1. Query `space.getSpace(space)`. Only an explicit SpaceNotFound means the space
   is absent. Listing then returns an empty page. A writer calls
   `space.createSpace(spaceType, skey, policy)` using the exact fixture policy.
   After creation or SpaceAlreadyExists, read the policy again.
2. Require the exact space and policy, including four boolean false values.
   Query `memberspace.listMembers(space, limit=1)`. Require an empty members
   array and no cursor. Abort on missing evidence, an unknown policy, a
   different owner, or any other readers. Never repair or relax the policy.
3. For a page, query `space.listRecords(space, repo, collection, limit, cursor?)`.
   Preserve opaque cursors, including punctuation. Stop on absent cursor.
   Validate every row before yielding the page. A denied or malformed response
   is an error. Never silently skip a row during deduplication.
4. For a write, allocate and persist a TID before starting. Encode microseconds
   since Unix epoch shifted left ten bits with a random ten-bit suffix as 13
   big-endian digits in `234567abcdefghijklmnopqrstuvwxyz`. Derive createdAt
   from that timestamp truncated to UTC milliseconds. Normalize tags to
   lowercase, fold whitespace, trim outer spaces and hyphens, and keep first
   occurrences in order.
5. Send audio, then optional cover, to `repo.uploadBlob` as raw bytes with its
   media type, the cover holding only what draws it (`_internal/images.py`).
   Verify MIME type, length and CIDv1 (raw, SHA-256). A PDS must
   keep unreferenced blobs inaccessible. Identical bytes already referenced
   publicly can remain public. A private record cannot revoke that access.
6. Recheck policy and membership. Submit `space.createRecord` with the exact
   space, repo, collection, rkey and record. Check URI and CID. Never call
   public createRecord, appview indexing or a public fallback.
7. A lost reply or key collision requires `space.getRecord` with the same
   four identifiers. Accept only matching URI and complete value. A different
   value is a conflict. If verification fails, retain the key and input for
   recovery. Never overwrite or allocate a fresh key automatically.

## Concurrency and failure model

Share one OAuth session per account and coordinate refresh per DID. Limit active
uploads before reading files. The Python default is two. Each operation owns
its key, buffers and immutable input for a retry. Reads can proceed while
writes are blocked. Cancellation releases capacity and may leave an unattached
blob or a committed record. Resume with the same key and files. Policy checks
and record creation are separate calls, so avoid changing membership during an
import. A server-side policy change can also affect access after creation.

| Perturbation of the fixture | Required result |
| --- | --- |
| Space already exists | Omit creation and validate the existing policy |
| Another writer creates it first | Re-read after SpaceAlreadyExists |
| Extra member or policy flag changed | Stop before the next record write |
| Access denied or redirect | Error, no public retry |
| Blob CID differs | Stop before writing a record |
| Commit persisted but response lost | Read back the exact key and compare |
| Same key, different record | Conflict, original untouched |
