"""Schema for joint four-seat predictions on the 27 maritime rule/size pairs."""

from __future__ import annotations

import hashlib
import json
import logging
from functools import lru_cache
from pathlib import Path
from typing import Any

import numpy as np

from sea_odds.features import FIELDS, encode

from .atlas import SCENES, SIZES
from .board import Chart, Game
from .forecast import MODEL, _player
from .quests import PROJECTS, near_fort, visible

SCHEMA = "voyage-joint-v2"
IDS = tuple(SCENES)
PUBLIC_EXTRA = (
    "mission_vp",
    "fog_left",
    "discoveries",
    "oasis",
    "gifts_left",
    "contacts",
    "permits",
    "cloth",
    "cloth_supply",
    "cloth_sites",
    "warships",
    "fort_integrity",
    "reachable_fort",
    "attacked",
    "wonder_choice",
    "wonder_stage",
    "worked",
    "deliveries",
)
PRIVATE_EXTRA = ("need_project",)
EXTRA = (*PUBLIC_EXTRA, *PRIVATE_EXTRA)
RAW = (*FIELDS, *EXTRA)
META = ("target", "turn", "phase", "actor", "deck", "map_id", "scale")


def cell(g: Game) -> str:
    return g["scene"] + "/" + g["size"]


def sample(
    board: Chart, g: Game, viewer: int | None = None, *, training: bool = False
) -> tuple[list[int], list[list[int]]]:
    b = visible(board, g)
    scene = g["scene"]
    meta = [
        g["target"],
        g["turn"],
        0 if g["phase"] == "roll" else (2 if g["steps"] else 1),
        g["active"],
        len(g["deck"]),
        IDS.index(scene),
        SIZES.index(g["size"]),
    ]
    rows = []
    q = g["quest"]
    for seat, p in enumerate(g["players"]):
        own = training or seat == viewer
        base = _player(b, g, seat, own)
        remaining = -1
        project = p["project"]
        if own and project is not None:
            remaining = sum(
                max(0, c - h) for c, h in zip(PROJECTS[project][2], p["hand"], strict=True)
            )
        extra = [
            p["bonus"] + p["cloth"] // 2,
            q.get("total", 0) - len(q.get("revealed", {})),
            p["explored"],
            int(p["oasis"]),
            sum(v["owner"] is None for v in q.get("gifts", [])),
            p["contacts"],
            p["permits"],
            p["cloth"],
            sum(v["left"] for v in q.get("villages", []) if seat in v["partners"]),
            sum(v["left"] > 0 for v in q.get("villages", [])),
            p["arms"],
            p["fort"],
            int(scene == "SC_PIRI" and near_fort(b, g, seat)),
            int(g["active"] == seat and q.get("attacked", False)),
            project + 1 if project is not None else 0,
            p["stage"],
            int(g["active"] == seat and q.get("built", False)),
            p["deliveries"],
            remaining,
        ]
        rows.append([base.get(k, -1) for k in FIELDS] + extra)
    return meta, rows


def matrix(meta: np.ndarray, seats: np.ndarray) -> tuple[np.ndarray, tuple[str, ...]]:
    base, names = encode(meta[:, :5], seats[:, :, : len(FIELDS)])
    fields: dict[str, np.ndarray] = {}
    m = meta[:, 5:7]
    for k, key in enumerate(IDS):
        fields[key] = np.broadcast_to((m[:, 0] == k)[:, None], base.shape[:2])
    fields["scale"] = np.broadcast_to(m[:, 1, None], base.shape[:2])
    for j, name in enumerate(PUBLIC_EXTRA):
        x = seats[:, :, len(FIELDS) + j].astype(np.float32)
        fields[name] = x
        if name in (
            "mission_vp",
            "contacts",
            "cloth",
            "warships",
            "fort_integrity",
            "wonder_stage",
        ):
            rivals = np.maximum.reduce([np.roll(x, t, axis=1) for t in (1, 2, 3)])
            fields["adv_" + name] = x - rivals
    fields["need_project"] = seats[:, :, -1]
    return np.concatenate(
        (base, np.stack(list(fields.values()), axis=2)), axis=2, dtype=np.float32
    ), (*names, *fields)


def masked(data: np.ndarray, names: tuple[str, ...]) -> np.ndarray:
    result = data.copy()
    result[..., names.index("hand_clay") : names.index(IDS[0])] = -1
    result[..., names.index("need_project")] = -1
    return result


def probability(values: np.ndarray, power: float) -> np.ndarray:
    x = np.clip(values, 1e-6, 1 - 1e-6) ** power
    return x / x.sum(axis=-1, keepdims=True)


class VoyageModel:
    def __init__(self, directory: Path):
        import lightgbm as lgb

        settings = json.loads((directory / "voyage.calibration.json").read_text(encoding="utf-8"))
        data = (directory / "voyage.txt").read_bytes()
        if (
            settings["schema"] != SCHEMA
            or settings["scenes"] != list(IDS)
            or settings["sizes"] != list(SIZES)
            or tuple(settings["raw"]) != RAW
            or settings["sha256"] != hashlib.sha256(data).hexdigest()
        ):
            raise ValueError("incompatible voyage weights")
        accepted = settings.get("accepted")
        permitted = {f"{s}/{k}" for s in IDS for k in SIZES}
        if (
            not isinstance(accepted, list)
            or any(not isinstance(c, str) or c not in permitted for c in accepted)
            or len(set(accepted)) != len(accepted)
        ):
            raise ValueError("invalid chart coverage")
        for scene in IDS:
            for view in ("public", "personal"):
                power = settings["powers"][scene][view]
                if type(power) not in (float, int) or not 0.25 <= power <= 3:
                    raise ValueError("invalid calibration")
        self.trees = lgb.Booster(model_str=data.decode("utf-8"))
        self.names = tuple(self.trees.feature_name())
        if self.names != tuple(settings["features"]):
            raise ValueError("incorrect feature order")
        self.settings = settings

    def supports(self, g: Game) -> bool:
        return bool(
            g.get("version") == 2
            and g["target"] == SCENES.get(g["scene"])
            and cell(g) in self.settings["accepted"]
        )

    def estimate(self, b: Chart, g: Game, viewer: int | None) -> list[float]:
        if (
            not self.supports(g)
            or g["phase"] not in ("roll", "main")
            or len(g["players"]) != 4
            or b.get("scene") != g["scene"]
            or b.get("size") != g["size"]
            or (viewer is not None and (type(viewer) is not int or not 0 <= viewer < 4))
        ):
            raise ValueError("unsupported position")
        meta, row = sample(b, g, viewer)
        x, names = matrix(np.asarray([meta]), np.asarray([row]))
        if names != self.names:
            raise ValueError("incompatible features")
        powers = self.settings["powers"][g["scene"]]
        exponent = powers["public" if viewer is None else "personal"]
        scores = np.asarray(self.trees.predict(x[0], num_threads=1))
        if scores.shape != (4,) or not np.isfinite(scores).all():
            raise ValueError("invalid probability output")
        return list(map(float, probability(scores, exponent)))


@lru_cache(maxsize=1)
def current_model() -> Any:
    if not (MODEL / "voyage.calibration.json").is_file():
        return None
    try:
        return VoyageModel(MODEL)
    except Exception:
        # A broken optional weight bundle cannot block moves or pause AI seats.
        logging.exception("Cannot load the maritime V2 forecast bundle")
        return None
