"""Duration/row-proportional endpoint-safe subsampling and exact row time weights."""

from __future__ import annotations

from typing import Mapping, Sequence

import numpy as np


def allocate_file_quotas(
    files: Sequence[str],
    budget: int | None,
    estimated_rows: Mapping[str, int] | None = None,
) -> dict[str, int | None]:
    """Allocate a dataset row budget across source files proportional to row count."""

    if not files:
        return {}
    if budget is None or int(budget) <= 0:
        return {path: None for path in files}
    total_budget = int(budget)
    weights = np.array([
        max(1, int((estimated_rows or {}).get(path, 0)))
        for path in files
    ], dtype=np.float64)
    total_weight = float(weights.sum())
    if total_weight <= 0:
        per = max(2, total_budget // len(files))
        return {path: per for path in files}
    raw_quotas = np.maximum(2.0, np.round(total_budget * (weights / total_weight)))
    return {path: int(q) for path, q in zip(files, raw_quotas)}


def segment_boundaries_from_labels(segment_ids: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Return ``(starts, ends)`` indices for contiguous segment blocks."""

    n = len(segment_ids)
    if n == 0:
        empty = np.zeros(0, dtype=np.int64)
        return empty, empty
    breaks = np.flatnonzero(segment_ids[1:] != segment_ids[:-1]).astype(np.int64) + 1
    starts = np.concatenate((np.array([0], dtype=np.int64), breaks))
    ends = np.concatenate((starts[1:], np.array([n], dtype=np.int64)))
    return starts, ends


def segment_endpoint_keep(
    segment_ids: Sequence | np.ndarray,
    max_points: int | None,
) -> np.ndarray:
    """Keep segment endpoints while allocating interior samples proportional to length.

    Unlike uniform per-segment quotas (which over-retain brief inter-trial steps
    relative to long stimulus trials and lose up to 34% of budget to integer
    stride rounding), this distributes ``max_points`` proportional to segment
    row count and selects exact ``round(linspace(0, L - 1, k))`` indices.
    """

    segment = np.asarray(segment_ids)
    n = len(segment)
    if n == 0:
        return np.zeros(0, dtype=bool)
    if not max_points or int(max_points) <= 0 or n <= int(max_points):
        return np.ones(n, dtype=bool)

    starts, ends = segment_boundaries_from_labels(segment)
    lengths = ends - starts
    budget = int(max_points)

    mandatory = np.minimum(lengths, 2)
    mandatory_sum = int(mandatory.sum())
    interior_avail = np.maximum(0, lengths - 2)
    total_interior = int(interior_avail.sum())

    if budget <= mandatory_sum or total_interior == 0:
        keep = np.zeros(n, dtype=bool)
        keep[starts] = True
        keep[ends - 1] = True
        return keep

    rem = budget - mandatory_sum
    # Largest-remainder proportional allocation so sum(targets) == min(n, budget).
    exact_extra = rem * (interior_avail.astype(np.float64) / total_interior)
    extra = np.minimum(interior_avail, np.floor(exact_extra).astype(np.int64))
    shortfall = int(rem - extra.sum())
    if shortfall > 0:
        remainders = np.where(extra < interior_avail, exact_extra - extra, -1.0)
        order = np.argsort(-remainders, kind="mergesort")
        can_add = remainders[order] >= 0
        top = order[can_add][:shortfall]
        extra[top] += 1

    targets = mandatory + extra
    keep = np.zeros(n, dtype=bool)
    full_mask = targets >= lengths
    if full_mask.any():
        for s, e in zip(starts[full_mask], ends[full_mask]):
            keep[s:e] = True
    sub_indices = np.flatnonzero(~full_mask)
    for idx in sub_indices:
        s = int(starts[idx])
        length = int(lengths[idx])
        k = int(targets[idx])
        if k <= 2:
            keep[s] = True
            keep[s + length - 1] = True
        else:
            chosen = s + np.round(np.linspace(0, length - 1, k)).astype(np.int64)
            keep[chosen] = True
    return keep


def compute_retained_row_dt(
    times_ns: np.ndarray,
    starts: np.ndarray,
    ends: np.ndarray,
) -> np.ndarray:
    """Return exact elapsed seconds represented by each retained sample.

    Uses midpoint (trapezoidal) interval attribution within each contiguous
    segment so that ``sum(row_dt[s:e]) == (times_ns[e-1] - times_ns[s]) / 1e9``
    for every segment with ``e - s >= 2``, and ``0.0`` for 1-row segments.
    """

    n = len(times_ns)
    if n == 0:
        return np.zeros(0, dtype=np.float32)
    t_sec = np.asarray(times_ns, dtype=np.float64) / 1e9
    out = np.zeros(n, dtype=np.float64)
    if n >= 2:
        # Interior midpoint span: 0.5 * (t[i+1] - t[i-1])
        if n >= 3:
            out[1:-1] = 0.5 * (t_sec[2:] - t_sec[:-2])
        lens = ends - starts
        multi = lens >= 2
        if multi.any():
            m_starts = starts[multi]
            m_ends = ends[multi]
            out[m_starts] = 0.5 * (t_sec[m_starts + 1] - t_sec[m_starts])
            out[m_ends - 1] = 0.5 * (t_sec[m_ends - 1] - t_sec[m_ends - 2])
        single = lens < 2
        if single.any():
            out[starts[single]] = 0.0
    else:
        out[0] = 0.0
    out = np.maximum(0.0, out)
    return out.astype(np.float32)
