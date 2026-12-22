import atlas_frame
import numpy as np


def wide_map(n: int = 400) -> np.ndarray:
    rng = np.random.default_rng(0)
    points = rng.uniform((-1.4, -1), (1.4, 1), (n, 2)) ** 3
    return atlas_frame.steady(points, np.full_like(points, np.nan))


def test_a_rebuild_that_comes_out_turned_and_mirrored_lands_where_it_was():
    served = wide_map()
    rebuilt = atlas_frame.turned(served * [-1, 1], 130) * 7 + 3
    assert np.abs(atlas_frame.steady(rebuilt, served) - served).max() < 1e-6


def test_new_tracks_do_not_need_a_spot_on_the_old_map():
    served = wide_map()
    before = served.copy()
    before[:50] = np.nan
    rebuilt = atlas_frame.turned(served, 75)
    assert np.abs(atlas_frame.steady(rebuilt, before) - served).max() < 1e-6


def test_a_tall_map_is_turned_to_fill_a_screen_without_changing_shape():
    tall = wide_map()[:, ::-1]
    out = atlas_frame.steady(tall, np.full_like(tall, np.nan))
    width, height = np.ptp(out, axis=0)
    assert width > height
    gaps = lambda p: np.linalg.norm(p[1:] - p[:-1], axis=1)
    ratio = gaps(out) / gaps(tall)
    assert np.ptp(ratio) < 1e-6


def test_the_turn_settles():
    first = atlas_frame.steady(
        atlas_frame.turned(wide_map(), 50), np.full((400, 2), np.nan)
    )
    assert np.abs(atlas_frame.steady(first, first) - first).max() < 1e-6


def test_spots_come_from_the_served_map():
    before = atlas_frame.placed_before(
        {"points": [{"id": "a", "x": 1, "y": 2}]}, ["b", "a"]
    )
    assert np.isnan(before[0]).all() and before[1].tolist() == [1, 2]
    assert np.isnan(atlas_frame.placed_before(None, ["a"])).all()


def test_a_new_track_lands_by_its_sound_and_nothing_else_moves():
    vectors = np.array([[1, 0]] * 5 + [[0, 1]] * 5 + [[1, 0.05]], dtype=float)
    before = np.array([[1, 1]] * 5 + [[-1, -1]] * 5 + [[np.nan, np.nan]])
    points = atlas_frame.keep_places(before, vectors)
    assert points[:10].tolist() == before[:10].tolist()
    assert points[10].tolist() == [1, 1]
    assert atlas_frame.keep_places(np.full((11, 2), np.nan), vectors) is None
