"""measure whether the map's far-off islands are as far off in the audio vectors."""

import os
from collections import Counter

import numpy as np
from sklearn.manifold import trustworthiness
from sklearn.metrics.pairwise import cosine_distances


def clumps(points: np.ndarray, gap: float) -> np.ndarray:
    d = np.linalg.norm(points[:, None] - points[None], axis=2)
    from scipy.sparse.csgraph import connected_components

    return connected_components(d < gap, directed=False)[1]


def layout(X_pca, n_neighbors, min_dist, seed, init="spectral"):
    import umap

    m = umap.UMAP(
        n_components=2,
        metric="cosine",
        n_neighbors=n_neighbors,
        min_dist=min_dist,
        random_state=seed,
        init=init,
    )
    Y = m.fit_transform(X_pca)
    lo, hi = Y.min(0), Y.max(0)
    return 2 * (Y - lo) / (hi - lo) - 1, m


def report(X, X_pca, X_2d, meta) -> None:
    from scipy.sparse.csgraph import connected_components
    from scipy.stats import spearmanr

    out = ["## islands"]
    n = len(X)
    raw = cosine_distances(X)
    centred = cosine_distances(X_pca)
    lab = clumps(X_2d, 0.15)
    groups = [np.flatnonzero(lab == g) for g, c in Counter(lab).most_common() if c >= 5]
    names = [Counter(meta[i]["artist_handle"] for i in g).most_common(3) for g in groups]
    out.append(f"{n} tracks; clumps at gap 0.15: {[len(g) for g in groups]}")
    for g, who in zip(groups, names):
        out.append(f"- {len(g)}: centre {X_2d[g].mean(0).round(2).tolist()} {who}")

    # each clump against the rest: neighbours shared, and nearest-outside vs nearest-inside
    out.append("\nclump | 15-nn outside (raw / centred) | median nearest outside | median nearest inside | centroid distance to rest | 2D gap")
    out.append("--- | --- | --- | --- | --- | ---")
    for g in groups:
        mask = np.zeros(n, bool)
        mask[g] = True
        cells = []
        for D in (raw, centred):
            E = D.copy()
            np.fill_diagonal(E, np.inf)
            nn = np.argsort(E[g], axis=1)[:, :15]
            cells.append(
                (
                    1 - mask[nn].mean(),
                    np.median(E[np.ix_(g, ~mask)].min(1)),
                    np.median(E[np.ix_(g, mask)].min(1)),
                    cosine_distances(
                        (X if D is raw else X_pca)[g].mean(0)[None],
                        (X if D is raw else X_pca)[~mask].mean(0)[None],
                    )[0, 0],
                )
            )
        gap = np.linalg.norm(X_2d[g][:, None] - X_2d[~mask][None], axis=2).min()
        out.append(
            f"{len(g)} | "
            + " | ".join(f"{a:.3f} / {b:.3f}" for a, b in zip(*cells))
            + f" | {gap:.2f}"
        )

    # split the same number of tracks at random regions: is the island's separation unusual among sounds?
    from sklearn.cluster import KMeans

    km = KMeans(20, n_init=5, random_state=0).fit_predict(X_pca)
    iu = np.triu_indices(20, 1)
    C = np.array([X[km == k].mean(0) for k in range(20)])
    P = np.array([X_pca[km == k].mean(0) for k in range(20)])
    M = np.array([X_2d[km == k].mean(0) for k in range(20)])
    e = lambda A: np.linalg.norm(A[:, None] - A[None], axis=2)
    out.append("\n20 k-means sounds, mean distance to the other 19, largest first (share of max):")
    order = np.argsort(-e(M).mean(1))
    for k in order[:8]:
        who = Counter(meta[i]["artist_handle"] for i in np.flatnonzero(km == k)).most_common(2)
        out.append(
            f"- {int((km == k).sum())} {who}: map {e(M).mean(1)[k] / e(M).mean(1).max():.2f}, "
            f"raw audio {e(C).mean(1)[k] / e(C).mean(1).max():.2f}, 50d {e(P).mean(1)[k] / e(P).mean(1).max():.2f}"
        )
    out.append(f"rank correlation of sound-to-sound distances, map vs raw: {spearmanr(e(M)[iu], e(C)[iu])[0]:.2f}")

    # does the island keep its place when only the seed or settings change?
    base = groups[0]
    others = [g for g in groups[1:] if len(g) >= 20]
    out.append("\nlayout | graph parts | trustworthiness | corr with raw | gap to body per clump " + str([len(g) for g in others]) + " | direction (deg)")
    out.append("--- | --- | --- | --- | --- | ---")
    runs = [(15, 0.1, s, "spectral") for s in (42, 1, 2, 3)]
    runs += [(15, 0.1, 42, "pca"), (30, 0.1, 42, "spectral"), (60, 0.1, 42, "spectral"), (100, 0.1, 42, "spectral"), (30, 0.3, 42, "spectral")]
    for nn, md, seed, init in runs:
        Y, m = layout(X_pca, nn, md, seed, init)
        parts, plab = connected_components(m.graph_, directed=False)
        M = np.array([Y[km == k].mean(0) for k in range(20)])
        gaps, dirs = [], []
        for g in others:
            gaps.append(round(float(np.linalg.norm(Y[g][:, None] - Y[base][None], axis=2).min()), 2))
            v = Y[g].mean(0) - Y[base].mean(0)
            dirs.append(int(np.degrees(np.arctan2(v[1], v[0]))))
        out.append(
            f"nn={nn} md={md} seed={seed} {init} | {parts} {sorted(Counter(plab).values(), reverse=True)[:4]} | "
            f"{trustworthiness(X_pca, Y, n_neighbors=15, metric='cosine'):.3f} | {spearmanr(e(M)[iu], e(C)[iu])[0]:.2f} | {gaps} | {dirs}"
        )
    text = "\n".join(out)
    print(text, flush=True)
    if path := os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(path, "a") as f:
            f.write(text + "\n\n")
