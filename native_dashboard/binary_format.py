"""Aligned binary column packer (`DDPK v2.1`) and bounded histogram encoders."""

from __future__ import annotations

import gzip
import json
import math
import struct
from typing import Any

import numpy as np
import pandas as pd


FORMAT_NAME = "trajectory-native-columns"
FORMAT_VERSION = 2


def _finite_float(values, *, fill=np.nan, dtype=np.float32) -> np.ndarray:
    arr = pd.to_numeric(values, errors="coerce").to_numpy(dtype=dtype)
    if not math.isnan(fill):
        arr[~np.isfinite(arr)] = dtype(fill)
    return arr


def _json_safe(value):
    if isinstance(value, dict):
        return {str(k): _json_safe(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(v) for v in value]
    if isinstance(value, np.ndarray):
        return [_json_safe(v) for v in value.tolist()]
    if isinstance(value, np.generic):
        return _json_safe(value.item())
    if isinstance(value, pd.Timestamp):
        return value.isoformat()
    if value is pd.NA or (isinstance(value, float) and not math.isfinite(value)):
        return None
    return value


def _encode_labels(values: pd.Series | np.ndarray) -> tuple[np.ndarray, list[str]]:
    text = pd.Series(values, copy=False).astype("string").fillna("unknown")
    codes, labels = pd.factorize(text, sort=False)
    labels_out = [str(value) for value in labels.tolist()]
    if len(labels_out) <= np.iinfo(np.uint16).max:
        return codes.astype(np.uint16, copy=False), labels_out
    return codes.astype(np.uint32, copy=False), labels_out


def _range(values: np.ndarray, default=(0.0, 0.0)) -> list[float]:
    arr = np.asarray(values)
    finite = arr[np.isfinite(arr)]
    if finite.size == 0:
        return [float(default[0]), float(default[1])]
    return [float(np.min(finite)), float(np.max(finite))]


def _histogram_payload(
    values: np.ndarray,
    bins: int = 48,
    *,
    display_hi: float | None = None,
    exact_range: tuple[float, float] | None = None,
) -> dict[str, Any]:
    """Small bounded histogram for data-guided browser range controls."""

    finite = np.asarray(values, dtype=float)
    finite = finite[np.isfinite(finite)]
    if finite.size == 0:
        return {
            "edges": [0.0, 1.0],
            "counts": [0],
            "range": [0.0, 1.0],
            "displayRange": [0.0, 1.0],
            "overflow": 0,
        }
    lo, hi = (
        exact_range
        if exact_range is not None
        else (float(np.min(finite)), float(np.max(finite)))
    )
    if display_hi is None:
        display_hi = float(np.percentile(finite, 99))
    display_hi = float(display_hi)
    if not math.isfinite(display_hi) or display_hi <= lo:
        padding = max(1.0, abs(lo) * 0.01)
        display_hi = min(hi, lo + padding) if hi > lo else lo + padding
    display_hi = min(
        max(display_hi, lo + 1e-12),
        hi if hi > lo else display_hi,
    )
    counts, edges = np.histogram(
        finite, bins=max(8, int(bins)), range=(lo, display_hi)
    )
    return {
        "edges": edges.astype(float).tolist(),
        "counts": counts.astype(int).tolist(),
        "range": [lo, hi],
        "displayRange": [lo, display_hi],
        "overflow": int(np.count_nonzero(finite > display_hi)),
        "finiteCount": int(finite.size),
        "upperPercentile": 0.99 if exact_range is None else None,
    }


def _pack_arrays(meta: dict[str, Any], arrays: dict[str, np.ndarray]) -> bytes:
    """Pack named typed arrays after an 8-byte-aligned UTF-8 JSON header."""

    descriptors: dict[str, dict[str, Any]] = {}
    chunks: list[bytes] = []
    offset = 0
    for name, source in arrays.items():
        arr = np.ascontiguousarray(source)
        if arr.dtype.byteorder == ">" or (
            arr.dtype.byteorder == "=" and not np.little_endian
        ):
            arr = arr.byteswap().newbyteorder("<")
        padding = (-offset) % max(1, min(8, arr.dtype.itemsize))
        if padding:
            chunks.append(b"\0" * padding)
            offset += padding
        descriptors[name] = {
            "dtype": arr.dtype.str,
            "offset": offset,
            "length": int(arr.size),
            "bytes": int(arr.nbytes),
        }
        raw = arr.tobytes(order="C")
        chunks.append(raw)
        offset += len(raw)

    header = dict(meta)
    header.update({
        "format": FORMAT_NAME,
        "version": FORMAT_VERSION,
        "arrays": descriptors,
        "bodyBytes": offset,
        "bodyPadding": 0,
    })
    safe_header = _json_safe(header)
    encoded = b""
    for _ in range(4):
        encoded = json.dumps(safe_header, separators=(",", ":")).encode("utf-8")
        padding = (-(4 + len(encoded))) % 8
        if safe_header["bodyPadding"] == padding:
            break
        safe_header["bodyPadding"] = padding
    encoded = json.dumps(safe_header, separators=(",", ":")).encode("utf-8")
    padding = (-(4 + len(encoded))) % 8
    if padding != safe_header["bodyPadding"]:
        safe_header["bodyPadding"] = padding
        encoded = json.dumps(safe_header, separators=(",", ":")).encode("utf-8")
        padding = (-(4 + len(encoded))) % 8
    return (
        struct.pack("<I", len(encoded)) + encoded + b"\0" * padding
        + b"".join(chunks)
    )


def compress_payload(payload: bytes, *, level: int = 3) -> bytes:
    """Compress a binary dataset payload once for non-loopback HTTP responses."""

    return gzip.compress(payload, compresslevel=level)
