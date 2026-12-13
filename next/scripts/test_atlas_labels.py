import numpy as np
from atlas_labels import TOP_PER_TRACK, Evidence, gather_evidence, split_lumped

rng = np.random.default_rng(0)


def blob(center: float, n: int) -> np.ndarray:
    return rng.normal(center, 0.05, size=(n, 4))


def leaning(groups: list[int], vocab: int = 40) -> np.ndarray:
    """each sub-sound's tracks lean to their own block of descriptions."""
    lean = np.zeros((len(groups), vocab), dtype=bool)
    for i, g in enumerate(groups):
        lean[i, g * TOP_PER_TRACK : (g + 1) * TOP_PER_TRACK] = True
    return lean


def test_unnamed_cluster_splits_into_nameable_pieces():
    # coarse 0 swallowed three unrelated sub-sounds; coarse 1 is one sound
    subs = np.array([0] * 20 + [1] * 20 + [2] * 20 + [3] * 20)
    coarse = np.array([0] * 60 + [1] * 20)
    X = np.vstack([blob(0, 20), blob(1, 20), blob(2, 20), blob(5, 20)])
    lean = leaning(list(subs))
    core = np.ones(len(subs), dtype=bool)
    tags = [[] for _ in subs]

    before = gather_evidence(coarse, core, tags, lean)
    assert before[0].phrases() == []  # would be "mixed sounds"
    assert before[1].phrases()

    after = split_lumped(coarse, subs, X, before, fallback_size=50)
    assert len(set(after[:60])) == 3
    assert (after[60:] == 1).all()
    assert 0 in set(after[:60])  # the old id stays in use
    for s in range(3):
        assert len(set(after[subs == s])) == 1  # sub-sounds stay whole

    named = gather_evidence(after, core, tags, lean)
    assert all(ev.phrases() for ev in named.values())


def test_named_and_unsplittable_clusters_are_left_alone():
    labels = np.array([0] * 10 + [1] * 10)
    subs = np.array([0] * 10 + [1] * 10)
    X = np.vstack([blob(0, 10), blob(1, 10)])
    evidence = {
        0: Evidence(10, [("drone", 0.9)], []),
        1: Evidence(10, [], []),  # nothing to name it by, but one sub-sound
    }
    assert (split_lumped(labels, subs, X, evidence, fallback_size=3) == labels).all()


def test_outsized_cluster_splits_even_with_a_name():
    # coarse 0 is named, but holds four sounds: 4x the size of the others
    subs = np.repeat(np.arange(7), 30)
    labels = np.array([0] * 120 + [1] * 30 + [2] * 30 + [3] * 30)
    X = np.vstack([blob(c, 30) for c in (0, 1, 2, 3, 6, 8, 10)])
    evidence = {
        c: Evidence(int((labels == c).sum()), [(f"sound {c}", 0.6)], [])
        for c in range(4)
    }
    after = split_lumped(labels, subs, X, evidence, fallback_size=50)
    assert len(set(after[:120])) == 4
    assert (after[120:] == labels[120:]).all()
    assert len(set(after)) == 7
