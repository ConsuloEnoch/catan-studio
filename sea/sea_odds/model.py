"""Read-only single-snapshot inference. No Java, pandas or training dependencies."""

from __future__ import annotations

import argparse
import hashlib
import json
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import lightgbm as lgb
import numpy as np

from sea_odds.features import FIELDS, SCENARIOS, SCHEMA, encode, parse


def probabilities(scores: np.ndarray, power: float) -> np.ndarray:
    """Joint four-way forecast. Only completed matches return exact zeros or ones."""
    scores = np.asarray(scores, dtype=float)
    if scores.ndim != 2 or scores.shape[1] != 4 or not np.isfinite(scores).all():
        raise ValueError("expected finite scores for four seats")
    if not np.isfinite(power) or not 0.2 <= power <= 4 or (scores < 0).any() or (scores > 1).any():
        raise ValueError("invalid calibration or scores")
    weights = np.clip(scores, 1e-6, 1 - 1e-6) ** power
    return weights / weights.sum(axis=1, keepdims=True)


class SeaOdds:
    """A matched pair of LightGBM trees and scenario-specific calibration."""

    def __init__(self, directory: Path | str):
        path = Path(directory)
        self.info = json.loads((path / "sea.calibration.json").read_text(encoding="utf-8"))
        trees = (path / "sea.txt").read_bytes()
        if (
            self.info.get("schema") != SCHEMA
            or self.info.get("fields") != list(FIELDS)
            or self.info.get("targets") != SCENARIOS
            or self.info.get("passed") is not True
            or hashlib.sha256(trees).hexdigest() != self.info.get("sha256")
        ):
            raise ValueError("model, calibration or scenario contract mismatch")
        self.booster = lgb.Booster(model_str=trees.decode("utf-8"))
        if self.booster.feature_name() != self.info["features"]:
            raise ValueError("incorrect feature ordering")
        for name in SCENARIOS:
            for view in ("public", "viewer"):
                power = self.info["powers"][name][view]
                if type(power) not in (int, float) or not 0.2 <= power <= 4:
                    raise ValueError("invalid calibration")

    def predict(self, position: Mapping[str, Any], *, viewer: int | None = None) -> list[float]:
        """Read a public snapshot, or just the named seat's private fields as well."""
        if set(position) == {"scenario", "target", "winner"}:
            name = position["scenario"]
            winner = position["winner"]
            if (
                not isinstance(name, str)
                or name not in SCENARIOS
                or type(position["target"]) is not int
                or position["target"] != SCENARIOS[name]
                or type(winner) is not int
                or not 0 <= winner < 4
                or (viewer is not None and (type(viewer) is not int or not 0 <= viewer < 4))
            ):
                raise ValueError("invalid terminal observation")
            return [float(i == winner) for i in range(4)]
        meta, x = parse(position, viewer)
        matrix, names = encode(meta, x)
        if list(names) != self.info["features"]:
            raise ValueError("model incompatible with this encoder")
        values = np.asarray(self.booster.predict(matrix[0], num_threads=1))
        mode = "public" if viewer is None else "viewer"
        power = self.info["powers"][position["scenario"]][mode]
        return [float(p) for p in probabilities(values.reshape(1, 4), power)[0]]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("--model", default=Path("model"), type=Path)
    parser.add_argument("--viewer", type=int, choices=range(4))
    args = parser.parse_args()
    model = SeaOdds(args.model)
    position = json.loads(args.snapshot.read_text(encoding="utf-8"))
    odds = model.predict(position, viewer=args.viewer)
    print(
        json.dumps(
            {"scenario": position["scenario"], "viewer": args.viewer, "win_probabilities": odds},
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
