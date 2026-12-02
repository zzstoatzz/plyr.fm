from ai_preferences import resolve

NS = "community.lexicon.preference.ai"
ENTITIES = {"plyr.fm", "api.next.plyr.fm"}


def record(scope: dict, **prefs: bool) -> dict:
    return {
        "scope": scope,
        "preferences": {
            k: {"allow": v, "updatedAt": "2026-12-02T00:00:00Z"}
            for k, v in prefs.items()
        },
    }


GLOBAL = {"$type": f"{NS}#globalScope"}


def test_nothing_stated_is_none():
    assert resolve([], "embedding", ENTITIES, "fm.plyr.track") is None
    assert (
        resolve(
            [record(GLOBAL, training=False)], "embedding", ENTITIES, "fm.plyr.track"
        )
        is None
    )


def test_global_deny():
    assert (
        resolve(
            [record(GLOBAL, embedding=False)], "embedding", ENTITIES, "fm.plyr.track"
        )
        is False
    )


def test_collection_override_beats_global():
    records = [
        record(GLOBAL, embedding=False),
        record(
            {"$type": f"{NS}#collectionScope", "collection": "fm.plyr.track"},
            embedding=True,
        ),
    ]
    assert resolve(records, "embedding", ENTITIES, "fm.plyr.track") is True


def test_entity_override_beats_collection():
    records = [
        record(
            {"$type": f"{NS}#collectionScope", "collection": "fm.plyr.track"},
            embedding=True,
        ),
        record({"$type": f"{NS}#entityScope", "entity": "plyr.fm"}, embedding=False),
    ]
    assert resolve(records, "embedding", ENTITIES, "fm.plyr.track") is False


def test_overrides_for_others_are_ignored():
    records = [
        record(GLOBAL, embedding=True),
        record(
            {"$type": f"{NS}#entityScope", "entity": "someone-else.com"},
            embedding=False,
        ),
        record(
            {"$type": f"{NS}#collectionScope", "collection": "app.bsky.feed.post"},
            embedding=False,
        ),
    ]
    assert resolve(records, "embedding", ENTITIES, "fm.plyr.track") is True


def test_override_without_the_category_falls_through():
    records = [
        record(GLOBAL, embedding=False),
        record({"$type": f"{NS}#entityScope", "entity": "plyr.fm"}, training=True),
    ]
    assert resolve(records, "embedding", ENTITIES, "fm.plyr.track") is False
