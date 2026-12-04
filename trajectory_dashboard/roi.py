"""Dash-free target/ROI geometry extracted from Unity scene configs."""

from __future__ import annotations

import math
import os
from typing import Iterable


def roi_xz(radius: float, angle_deg: float) -> tuple[float, float]:
    """Convert Unity left-handed ground-plane polar coordinates to X/Z."""

    angle = math.radians(angle_deg)
    return radius * math.sin(angle), radius * math.cos(angle)


def rois_from_config(config: dict) -> list[dict]:
    """Extract polar or cartesian target objects from one scene config."""

    result: list[dict] = []
    objects = config.get("objects", []) if isinstance(config, dict) else []
    for item in objects:
        if not isinstance(item, dict):
            continue
        position = item.get("position") or {}
        if position.get("radius") is not None and position.get("angle") is not None:
            radius = float(position["radius"])
            angle = float(position["angle"])
            if radius <= 0:
                continue
            x, z = roi_xz(radius, angle)
        elif position.get("x") is not None and position.get("z") is not None:
            x = float(position["x"])
            z = float(position["z"])
            radius = math.hypot(x, z)
            angle = math.degrees(math.atan2(x, z))
        else:
            continue
        scale = item.get("scale") or {}
        side = "left" if x < -1e-6 else "right" if x > 1e-6 else "centre"
        result.append({
            "x": x,
            "z": z,
            "angle": angle,
            "r": radius,
            "scale": abs(float(scale.get("x", 1) or 1)),
            "type": item.get("type", "object"),
            "side": side,
        })
    return result


def _short_config_name(filename: str) -> str:
    return (
        filename.split("_ControlScene_")[-1]
        if "_ControlScene_" in filename else filename
    )


def _is_non_treatment_config_name(filename: str) -> bool:
    lname = filename.lower()
    return (
        "system_config" in lname
        or "sequenceconfig" in lname
        or "metadata" in lname
    )


def _geometry_signature(rois: list[dict]) -> tuple:
    return tuple(sorted(
        (
            round(float(roi.get("x", 0.0)), 4),
            round(float(roi.get("z", 0.0)), 4),
            str(roi.get("side", "")),
            str(roi.get("type", "")),
        )
        for roi in rois
    ))


def _validate_and_extract_rois(config: dict, *, key: str, folder_path: str, strict: bool) -> list[dict]:
    try:
        if strict and isinstance(config, dict):
            for item in config.get("objects", []):
                if not isinstance(item, dict):
                    continue
                position = item.get("position") or {}
                for field in ("x", "z", "radius", "angle"):
                    if position.get(field) is not None and not math.isfinite(float(position[field])):
                        raise ValueError(f"Nonfinite target {field}")
        rois = rois_from_config(config)
    except (ValueError, TypeError, OverflowError, AttributeError) as exc:
        if not strict:
            raise
        raise ValueError(
            f"Invalid target geometry in config '{key}' in folder "
            f"'{folder_path}': target positions and scales must be "
            "finite numbers. Correct the scene config and reload."
        ) from exc
    if strict and any(
        not math.isfinite(float(roi[field]))
        for roi in rois
        for field in ("x", "z", "angle", "r", "scale")
    ):
        raise ValueError(
            f"Invalid target geometry in config '{key}' in folder "
            f"'{folder_path}': target positions and scales must be "
            "finite numbers. Correct the scene config and reload."
        )
    return rois


def rois_by_config(metadata: list[dict], *, strict: bool = False) -> dict[str, list[dict]]:
    """Map short ConfigFile names to target geometry, inferring empty configs.

    Strict mode refuses malformed/nonfinite targets and conflicting actual
    geometries for one short config name. Empty configs retain the established
    modal-target inference policy.
    """

    result: dict[str, list[dict]] = {}
    all_keys: list[str] = []
    geometry_samples: list[list[dict]] = []
    geometry_sources: dict[str, tuple[tuple, str]] = {}
    for folder in metadata or []:
        seq_keys = [
            _short_config_name(value)
            for value in (folder.get("sequence_order") or [])
            if value and not _is_non_treatment_config_name(str(value))
        ]
        all_keys.extend(seq_keys)
        folder_path = str(folder.get("folder") or "<unknown folder>")
        local_configs = dict(folder.get("configs") or {})
        streaming_configs = folder.get("streaming_configs") or {}
        if streaming_configs:
            present_short = {_short_config_name(fn) for fn in local_configs}
            for s_name, s_cfg in streaming_configs.items():
                s_short = _short_config_name(s_name)
                if s_short not in present_short and (not seq_keys or s_short in seq_keys):
                    local_configs[s_name] = s_cfg
                    present_short.add(s_short)

        for filename, config in local_configs.items():
            if _is_non_treatment_config_name(filename):
                continue
            key = _short_config_name(filename)
            all_keys.append(key)
            rois = _validate_and_extract_rois(
                config, key=key, folder_path=folder_path, strict=strict,
            )
            if rois:
                if strict:
                    signature = _geometry_signature(rois)
                    previous = geometry_sources.get(key)
                    if previous is not None and previous[0] != signature:
                        raise ValueError(
                            f"Conflicting target geometry for config '{key}' "
                            f"in folders '{previous[1]}' and '{folder_path}'. "
                            "Use distinct config names in the scene sequences "
                            "when target positions differ, or load these "
                            "folders separately."
                        )
                    geometry_sources.setdefault(key, (signature, folder_path))
                geometry_samples.append(rois)
                result.setdefault(key, rois)
    signatures: dict[tuple, tuple[int, list[dict]]] = {}
    for rois in geometry_samples:
        signature = _geometry_signature(rois)
        count, _ = signatures.get(signature, (0, rois))
        signatures[signature] = (count + 1, rois)
    modal = max(signatures.values(), key=lambda item: item[0])[1] if signatures else []
    if modal:
        for key in dict.fromkeys(all_keys):
            if key and key not in result:
                result[key] = [
                    dict(roi, inferred=True, inferred_from="modal targets")
                    for roi in modal
                ]
    return result


def resolve_rois_with_conflicts(
    metadata: list[dict],
    extra_config_names: Iterable[str] = (),
) -> tuple[dict[str, list[dict]], dict[str, list[dict]], list[str]]:
    """Extract global ROIs, per-``folder::config`` ROIs, and conflicting config names.

    Validates all target coordinates strictly for finiteness (raising ``ValueError``
    on corrupt ``NaN``/``Inf`` targets), while scoping multi-session parameter
    sweeps (e.g. ``TVM``, ``DHHM``) into ``rois_by_folder_config`` instead of
    refusing to load the dataset.
    """

    global_rois: dict[str, list[dict]] = {}
    by_folder_config: dict[str, list[dict]] = {}
    conflicts: set[str] = set()
    all_keys: list[str] = [
        _short_config_name(str(name))
        for name in extra_config_names
        if name and str(name) != "unknown" and not _is_non_treatment_config_name(str(name))
    ]
    geometry_samples: list[list[dict]] = []
    geometry_sources: dict[str, tuple[tuple, str]] = {}
    folder_empty_keys: list[tuple[str, str]] = []

    for folder in metadata or []:
        folder_path = str(folder.get("folder") or "<unknown folder>")
        folder_label = (
            str(folder.get("folder_label") or "")
            or os.path.basename(os.path.normpath(folder_path))
            or folder_path
        )
        seq_keys = [
            _short_config_name(value)
            for value in (folder.get("sequence_order") or [])
            if value and not _is_non_treatment_config_name(str(value))
        ]
        all_keys.extend(seq_keys)

        local_configs = dict(folder.get("configs") or {})
        streaming_configs = folder.get("streaming_configs") or {}
        if streaming_configs:
            present_short = {_short_config_name(fn) for fn in local_configs}
            wanted = set(seq_keys) | set(all_keys)
            for s_name, s_cfg in streaming_configs.items():
                s_short = _short_config_name(s_name)
                if s_short not in present_short and (not wanted or s_short in wanted):
                    local_configs[s_name] = s_cfg
                    present_short.add(s_short)

        seen_in_folder: set[str] = set()
        for filename, config in local_configs.items():
            if _is_non_treatment_config_name(filename):
                continue
            key = _short_config_name(filename)
            all_keys.append(key)
            seen_in_folder.add(key)
            rois = _validate_and_extract_rois(
                config, key=key, folder_path=folder_path, strict=True,
            )
            if rois:
                by_folder_config[f"{folder_label}::{key}"] = rois
                signature = _geometry_signature(rois)
                previous = geometry_sources.get(key)
                if previous is not None and previous[0] != signature:
                    conflicts.add(key)
                else:
                    geometry_sources.setdefault(key, (signature, folder_path))
                geometry_samples.append(rois)
                global_rois.setdefault(key, rois)
            else:
                folder_empty_keys.append((folder_label, key))

        for seq_key in seq_keys:
            if seq_key not in seen_in_folder:
                folder_empty_keys.append((folder_label, seq_key))

    # Remove ambiguous global entries for conflicting config names; segment-level
    # lookups resolve exact geometry through ``<folder>::<config>``.
    for conflict_key in conflicts:
        global_rois.pop(conflict_key, None)

    signatures: dict[tuple, tuple[int, list[dict]]] = {}
    for rois in geometry_samples:
        signature = _geometry_signature(rois)
        count, _ = signatures.get(signature, (0, rois))
        signatures[signature] = (count + 1, rois)
    modal = max(signatures.values(), key=lambda item: item[0])[1] if signatures else []
    if modal:
        inferred_rois = [
            dict(roi, inferred=True, inferred_from="modal targets")
            for roi in modal
        ]
        for key in dict.fromkeys(all_keys):
            if key and key not in global_rois and key not in conflicts:
                global_rois[key] = [dict(r) for r in inferred_rois]
        for folder_label, key in folder_empty_keys:
            fk = f"{folder_label}::{key}"
            if fk not in by_folder_config and key not in conflicts:
                by_folder_config[fk] = [dict(r) for r in inferred_rois]

    return global_rois, by_folder_config, sorted(conflicts)


__all__ = ["roi_xz", "rois_from_config", "rois_by_config", "resolve_rois_with_conflicts"]
