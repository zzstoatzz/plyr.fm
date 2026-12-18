-- plyr's copy of the public records that decide who can open a gated space:
-- artists' policies (fm.plyr.policy) and storefront receipts in buyers' repos.
-- The records stay in their owners' repos and stay the authority; this is a
-- derived index the ingester keeps from the network (each copy proven
-- against its repo's signed commit), rebuilt by reading the repos again, and
-- read by checkAccess so a play doesn't wait on other servers. A check that
-- the copy can't answer yes still reads the repos live.

CREATE TABLE plyr_index.access_records (
    owner_did TEXT NOT NULL,
    collection TEXT NOT NULL,
    rkey TEXT NOT NULL,
    record_cid TEXT,
    -- the record as atproto JSON; null for a deleted record
    record_json TEXT,
    deleted BOOLEAN NOT NULL,
    commit_rev TEXT NOT NULL,
    indexed_at_us BIGINT NOT NULL,
    -- an event for this record whose state couldn't be proven: until it is,
    -- checks read this owner's collection from the repo, not from here
    unproven BOOLEAN NOT NULL DEFAULT false,
    PRIMARY KEY (owner_did, collection, rkey),
    CONSTRAINT ck_access_records_indexed_at CHECK (indexed_at_us >= 0),
    CONSTRAINT ck_access_records_live_or_tombstone CHECK (
        (deleted AND record_cid IS NULL AND record_json IS NULL)
        OR (NOT deleted AND record_cid IS NOT NULL AND record_json IS NOT NULL)
    )
);

CREATE INDEX ix_access_records_collection_owner ON plyr_index.access_records (collection, owner_did) WHERE NOT deleted;
