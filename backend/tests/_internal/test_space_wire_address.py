"""stored (at://{did}/space/...) vs wire (at:space/{did}/...) space addresses."""

from backend._internal.atproto.spaces.uris import (
    from_space_wire,
    from_space_wire_deep,
    parse_space_record_uri,
    parse_space_uri,
    space_wire_args,
    to_space_wire,
)

STORED = "at://did:plc:artist/space/fm.plyr.privateMedia/playback"
WIRE = "at:space/did:plc:artist/fm.plyr.privateMedia/playback"
RECORD = "/did:plc:artist/fm.plyr.track/3abc"


def test_round_trip_space_and_record() -> None:
    assert to_space_wire(STORED) == WIRE
    assert to_space_wire(STORED + RECORD) == WIRE + RECORD
    assert from_space_wire(WIRE) == STORED
    assert from_space_wire(WIRE + RECORD) == STORED + RECORD
    # idempotent from either side
    assert to_space_wire(WIRE) == WIRE
    assert from_space_wire(STORED) == STORED


def test_other_strings_are_untouched() -> None:
    for text in ("at://did:plc:a/fm.plyr.track/r", "hello", "", "at:space/notadid/x"):
        assert to_space_wire(text) == text
        assert from_space_wire(text) == text


def test_parse_accepts_either_form() -> None:
    assert parse_space_uri(WIRE) == parse_space_uri(STORED)
    parsed = parse_space_record_uri(WIRE + RECORD)
    assert parsed.space == STORED
    assert parsed.rkey == "3abc"


def test_deep_and_args() -> None:
    body = {"spaces": [{"uri": WIRE, "n": 1}], "commit": {"space": WIRE}}
    assert from_space_wire_deep(body) == {
        "spaces": [{"uri": STORED, "n": 1}],
        "commit": {"space": STORED},
    }
    assert space_wire_args({"space": STORED, "repo": "x"}) == {
        "space": WIRE,
        "repo": "x",
    }
    assert space_wire_args(None) is None
    assert space_wire_args({"repo": "x"}) == {"repo": "x"}
