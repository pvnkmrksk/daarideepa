"""Geometry-aware stimulus naming and mirrored-control pairing for MATREX configs."""

from __future__ import annotations

import json
import os
import re
from typing import Any


_CONFIG_LABELS = {
    "Choice_00.json": "Blank",
    "Choice_All.json": "All (Push + Pull + Shear)",
    "Choice_Push.json": "Push",
    "Choice_Pull.json": "Pull",
    "Choice_Shear.json": "Shear",
    "Choice_empty.json": "Empty",
    "Choice_Empty_Empty.json": "Empty vs Empty",
}

_CONFIG_WORD_REPLACEMENTS = {
    "noflip": "no flip",
    "subnoflip": "near / no flip",
    "subflip": "near / flip",
    "bigfarnoflip": "far / no flip",
    "bigfarflip": "far / flip",
    "unibg": "uniform background",
}

# Only split hyphens between letters so signed numbers like ``-30`` or ``-45`` stay intact.
_WORD_HYPHEN_RE = re.compile(r"(?<=[A-Za-z])-(?=[A-Za-z])")
_CELESTIAL_RE = re.compile(r"^choice_([L_])([S_])([M_])(?:_+(agl-?\d+))?$", re.IGNORECASE)


def _split_tokens(text: str) -> list[str]:
    normalized = _WORD_HYPHEN_RE.sub("_", text)
    return [part for part in normalized.split("_") if part]


def _humanize_config_word(word: str) -> str:
    return _CONFIG_WORD_REPLACEMENTS.get(
        word.lower(), word.replace("noflip", "no flip")
    )


def _config_pair_words(raw: str) -> list[str] | None:
    """Extract the two stimulus names around a filename ``_x_`` marker."""

    stem = os.path.splitext(str(raw or ""))[0]
    marker = stem.lower().rfind("_x_")
    if marker < 0:
        return None
    before, after = stem[:marker], stem[marker + 3:]
    right_parts = _split_tokens(after)
    left_parts = _split_tokens(before)
    if not right_parts or len(left_parts) < len(right_parts):
        return None
    left_parts = left_parts[-len(right_parts):]
    return [
        " ".join(_humanize_config_word(part) for part in left_parts),
        " ".join(_humanize_config_word(part) for part in right_parts),
    ]


def _config_words(raw: str) -> list[str]:
    text = str(raw or "unknown")
    if text in _CONFIG_LABELS:
        return [_CONFIG_LABELS[text]]
    stem = os.path.splitext(text)[0]

    celestial = _CELESTIAL_RE.match(stem)
    if celestial:
        cues = "".join(
            ch.upper()
            for ch in (celestial.group(1), celestial.group(2), celestial.group(3))
            if ch != "_"
        )
        cue_label = cues if cues else "Blank sky"
        agl = celestial.group(4)
        return [cue_label, agl] if agl else [cue_label]

    for prefix in ("Choice_", "BinaryChoice_"):
        if stem.startswith(prefix):
            stem = stem[len(prefix):]
            break
    words = _split_tokens(stem)
    return [_humanize_config_word(word) for word in words] or [text]


def _geometry_value(value: Any) -> float:
    rounded = round(float(value), 4)
    return 0.0 if rounded == 0 else rounded


def _reflected_side_signature(targets: list[dict], side: str) -> tuple:
    return tuple(sorted(
        (
            _geometry_value(abs(float(target.get("x", 0.0)))),
            _geometry_value(target.get("z", 0.0)),
            _geometry_value(target.get("r", 0.0)),
            str(target.get("type", "object")),
        )
        for target in targets
        if target.get("side") == side
    ))


def _config_presentation(raw: str, targets: list[dict] | None = None) -> dict[str, Any]:
    """Describe a config in Unity left/right space and its mirror pool.

    Supports both 1-vs-1 Choice scenes and multi-object scenes (e.g. 3 left vs
    3 right locusts) by pairing two stimulus labels with the authored side groups.
    """

    words = _config_pair_words(raw) or _config_words(raw)
    actual = [
        target for target in (targets or [])
        if not target.get("inferred") and target.get("side") in {"left", "right"}
    ]
    side_words: dict[str, str] = {}
    if len(words) == 2 and actual:
        ordered_sides = list(dict.fromkeys(str(target["side"]) for target in actual))
        if len(ordered_sides) == 2:
            left_count = sum(1 for t in actual if t["side"] == "left")
            right_count = sum(1 for t in actual if t["side"] == "right")
            # Pair when 1-vs-1 or symmetric N-vs-N multi-object target groups
            if len(actual) == 2 or left_count == right_count:
                for word, side in zip(words, ordered_sides):
                    side_words[side] = word
    elif len(words) == len(actual) and actual:
        for word, target in zip(words, actual):
            side_words.setdefault(str(target["side"]), word)

    paired = set(side_words) == {"left", "right"}
    if not paired:
        label = " · ".join(words)
        return {
            "label": label,
            "mirrorKey": f"unpaired:{raw}",
            "mirrorLabel": label,
            "mirrorSign": 1,
            "left": None,
            "right": None,
        }

    left, right = side_words["left"], side_words["right"]
    geometry = tuple(sorted(
        (
            _geometry_value(abs(float(target.get("x", 0.0)))),
            _geometry_value(target.get("z", 0.0)),
            _geometry_value(target.get("r", 0.0)),
            str(target.get("type", "object")),
        )
        for target in actual
    ))
    canonical = tuple(sorted((left, right), key=str.casefold))
    mirror_key = json.dumps([canonical, geometry], separators=(",", ":"))
    return {
        "label": f"Left: {left} · Right: {right}",
        "mirrorKey": mirror_key,
        "mirrorLabel": f"Left: {canonical[0]} · Right: {canonical[1]} · mirrored pool",
        "mirrorSign": 1 if left == canonical[0] else -1,
        "left": left,
        "right": right,
    }


def _display_config(raw: str, targets: list[dict] | None = None) -> str:
    """Return a geometry-aware default label; the browser can edit it live."""

    return str(_config_presentation(raw, targets)["label"])


def build_mirror_pool_mapping(
    config_names: list[str],
    rois: dict[str, list[dict]],
) -> tuple[dict[str, dict[str, Any]], list[str], list[int], list[int]]:
    """Build config presentations and mirror-pool indices/signs."""

    presentations = {
        raw: _config_presentation(raw, rois.get(raw, []))
        for raw in config_names
    }
    mirror_members: dict[str, list[dict[str, Any]]] = {}
    for presentation in presentations.values():
        mirror_members.setdefault(str(presentation["mirrorKey"]), []).append(presentation)

    poolable_keys = {
        key for key, members in mirror_members.items()
        if len(members) > 1
        and {int(member["mirrorSign"]) for member in members} == {-1, 1}
    }
    mirror_indices: dict[str, int] = {}
    mirror_labels: list[str] = []
    raw_to_mirror: list[int] = []
    raw_mirror_sign: list[int] = []
    for raw in config_names:
        presentation = presentations[raw]
        poolable = str(presentation["mirrorKey"]) in poolable_keys
        presentation["poolable"] = poolable
        key = str(presentation["mirrorKey"]) if poolable else f"unpaired:{raw}"
        mirror_label = presentation["mirrorLabel"] if poolable else presentation["label"]
        mirror_sign = int(presentation["mirrorSign"]) if poolable else 1
        if key not in mirror_indices:
            mirror_indices[key] = len(mirror_labels)
            mirror_labels.append(str(mirror_label))
        raw_to_mirror.append(mirror_indices[key])
        raw_mirror_sign.append(mirror_sign)
    return presentations, mirror_labels, raw_to_mirror, raw_mirror_sign
