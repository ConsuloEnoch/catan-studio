"""Exercise campaign validation, epoch resume, candidate selection and held-out reporting."""

from __future__ import annotations

import json
from dataclasses import asdict
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from catan_coach.domain.campaign import SPLITS, Match
from catan_coach.engine import train_campaign as campaign
from catan_coach.engine.analysis_cache import write_cache
from catan_coach.engine.graph_corpus import digest
from catan_coach.engine.graph_features import graph_encoder, schema_id
from catan_coach.engine.graph_policy import GraphPolicy
from catan_coach.engine.v2_runner import checked_index
from catan_coach.models.gnn import initial_weights
from catan_coach.models.gnn_model import GnnModel
from catan_coach.models.train_gnn import train_policy

pytestmark = pytest.mark.engine


def _example(dest: Path, seed: int) -> None:
    enc = graph_encoder()
    rng = np.random.default_rng(seed)
    x = np.zeros((12, enc.layout.observation_width), np.float32)
    x[:, enc.global_columns[:6]] = rng.uniform(0, 12, (len(x), 6))
    x[:, enc.free_start :] = 1
    labels = np.tile([0.0, 1.0], len(x)).astype(np.float32)
    actions = np.zeros((len(x) * 2, 15), np.int16)
    actions[:, 1:5] = -1
    actions[1::2, 0] = 17
    dest.parent.mkdir(parents=True, exist_ok=True)
    np.savez(
        dest,
        observations=x,
        actions=actions,
        offsets=np.arange(0, len(labels) + 1, 2),
        targets=labels,
        weights=np.ones(len(x), np.float32),
        schema=schema_id(),
    )


def _small_campaign(root: Path, stage: str, monkeypatch: pytest.MonkeyPatch) -> list[Match]:
    planned = [Match(stage, "A", key, 200 + i, 0, ("vfp",) * 4) for i, key in enumerate(SPLITS)]
    monkeypatch.setattr(campaign, "matches", lambda _: planned)
    folder = root / stage
    write_cache(
        folder / "schedule.json",
        {"schema": schema_id(), "stage": stage, "schedule": [asdict(m) for m in planned]},
    )
    results = []
    for match in planned:
        dest = folder / match.split / f"{match.key}.npz"
        _example(dest, match.seed)
        row = {
            "match": asdict(match),
            "board": f"board-{match.seed}",
            "winner": 0,
            "sha256": digest(dest),
            "seconds": 1,
            "bytes": dest.stat().st_size,
            "examples": 12,
        }
        write_cache(folder / "results" / f"{match.key}.json", row)
        results.append(row)
    index = checked_index(results, folder)
    write_cache(folder / "index.json", {**index, "attempts": 4, "dropped": 0})
    return planned


def test_resume_from_epoch_is_identical_and_damaged_checkpoint_is_rejected(tmp_path: Path) -> None:
    torch = pytest.importorskip("torch")
    torch.set_num_threads(1)
    train = tmp_path / "train.npz"
    dev = tmp_path / "dev.npz"
    _example(train, 0)
    _example(dev, 1)
    state = tmp_path / "checkpoint.state"
    out = tmp_path / "candidate.npz"
    reference = tmp_path / "reference.npz"

    def run(epochs: int, target: Path, checkpoint: Path | None) -> dict[str, Any]:
        return train_policy(
            [train],
            [dev],
            target,
            device="cpu",
            seed=2,
            batch_size=5,
            dataset_id="example",
            epochs=epochs,
            resume_path=checkpoint,
        )

    expected = run(2, reference, None)
    run(1, out, state)
    info = run(2, out, state)
    assert info["dev_loss"] == pytest.approx(expected["dev_loss"])
    assert GraphPolicy.load(out).cache_key == GraphPolicy.load(reference).cache_key
    state.write_bytes(state.read_bytes()[:-5])
    with pytest.raises(ValueError, match="damaged"):
        run(2, out, state)


@pytest.mark.parametrize("pilot", [True, False])
def test_campaign_freezes_one_gnn_and_reports_only_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, pilot: bool
) -> None:
    stage = "pilot" if pilot else "corpus"
    planned = _small_campaign(tmp_path, stage, monkeypatch)
    fits = []
    reports = []

    def train(
        paths: list[Path],
        dev: list[Path],
        out: Path,
        *,
        graph: bool,
        seed: int,
        epochs: int,
        **kwargs: Any,
    ) -> dict[str, Any]:
        assert paths == [tmp_path / stage / "train" / f"{planned[0].key}.npz"]
        assert dev == [tmp_path / stage / "dev" / f"{planned[1].key}.npz"]
        assert epochs == (3 if pilot else 15)
        assert kwargs["device"] == "cuda"
        layout = graph_encoder().layout
        name = "gnn-s" if graph else "mlp"
        net = GnnModel(
            layout,
            initial_weights(layout, seed),
            np.zeros(layout.global_dim, np.float32),
            np.ones(layout.global_dim, np.float32),
            graph=graph,
        )
        net.save(out)
        fits.append((name, seed))
        return {
            "architecture": name,
            "seed": seed,
            "dev_loss": abs(seed - 1) + 1 if graph else 0.0001,
        }

    def evaluate(paths: list[Path], out: Path, *, device: str) -> dict[str, int]:
        assert device == "cuda"
        reports.append(out)
        assert paths == [tmp_path / stage / "report" / f"{planned[3].key}.npz"]
        assert (tmp_path / stage / "training" / "selection.json").exists()
        return {"count": 12}

    monkeypatch.setattr(campaign, "train_policy", train)
    monkeypatch.setattr(campaign, "evaluate_policy", evaluate)
    result = campaign.train_campaign(tmp_path, pilot=pilot)
    assert result["selection"]["name"] == ("gnn-s-0" if pilot else "gnn-s-1")
    assert campaign.train_campaign(tmp_path, pilot=pilot) == result
    assert len(fits) == (1 if pilot else 6)
    assert reports == [tmp_path / ("pilot_model.npz" if pilot else "candidate.npz")]
    reports[0].write_bytes(b"changed")
    with pytest.raises(ValueError, match="refusing"):
        campaign.train_campaign(tmp_path, pilot=pilot)
    assert reports[0].read_bytes() == b"changed" and len(reports) == 1


def test_corrupt_source_rejected_before_training(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    planned = _small_campaign(tmp_path, "pilot", monkeypatch)
    (tmp_path / "pilot" / "train" / f"{planned[0].key}.npz").write_bytes(b"other")
    with pytest.raises(ValueError, match="unverified shard"):
        campaign.train_campaign(tmp_path, pilot=True)


def test_swapped_splits_rejected_before_training(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _small_campaign(tmp_path, "pilot", monkeypatch)
    index = tmp_path / "pilot" / "index.json"
    data = json.loads(index.read_text(encoding="utf-8"))
    groups = data["shards"]
    groups["train"], groups["dev"] = groups["dev"], groups["train"]
    write_cache(index, data)
    with pytest.raises(ValueError, match="invalid split"):
        campaign.train_campaign(tmp_path, pilot=True)
