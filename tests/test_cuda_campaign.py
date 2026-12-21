"""CUDA is optional for desktop users. Explicit GPU experiments must stay on GPU."""

from __future__ import annotations

import json
from importlib.util import find_spec
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from catan_coach import v2
from catan_coach.domain.campaign import TABLES, Match
from catan_coach.engine import graph_corpus as corpus
from catan_coach.engine.action_encoding import encode_actions
from catan_coach.engine.campaign_features import BoardColumns
from catan_coach.engine.cuda_graph import CudaGraph
from catan_coach.engine.features import feature_vector
from catan_coach.engine.graph_features import graph_encoder, graph_observation
from catan_coach.engine.trades import listed_actions
from catan_coach.engine.v2_runner import CUDA_FILES, freeze, manifest
from catan_coach.models.cuda_policy import CudaPolicy
from catan_coach.models.cuda_trees import CudaTeacher, _flatten
from catan_coach.models.gbdt import GbdtModel
from catan_coach.models.gnn import Forward, initial_weights
from catan_coach.models.gnn_model import GnnModel

pytestmark = pytest.mark.engine
MODEL = Path(__file__).resolve().parents[1] / "model.txt"


def _table() -> Any:
    return corpus.new_table(Match("test", "A", "train", 844400, 0, TABLES["A"]), MODEL)


def test_cache_recomputes_live_fields_and_invalidates_changed_boards() -> None:
    game = _table()
    cache = BoardColumns(8)
    for i in range(100):
        if i < 16 or i % 7 == 0:
            for color in game.state.colors:
                expected = feature_vector(game, color)
                first = cache.vector(game, color)
                np.testing.assert_array_equal(first, expected)
                first.fill(-9)
                np.testing.assert_array_equal(cache.vector(game, color), expected)
        game.play_tick()
    assert len(cache.templates) <= 8 and len(cache.geometry) <= 8


def test_cuda_required_interrupts_instead_of_running_cpu(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def absent(name: str) -> Any:
        raise ImportError(name)

    monkeypatch.setenv("PYTHONHASHSEED", "0")
    monkeypatch.setattr(v2, "import_module", absent)
    monkeypatch.setattr(v2, "ROOT", tmp_path / "src" / "catan_coach")
    with pytest.raises(RuntimeError, match="no CPU fallback"):
        v2.run(tmp_path, "all", 1, "cuda", MODEL)
    status = json.loads((tmp_path / "state.json").read_text(encoding="utf-8"))
    assert status["state"] == "paused" and status["device"] == "cuda"
    assert not (tmp_path / "smoke").exists()


def test_accelerator_and_device_are_frozen(tmp_path: Path) -> None:
    path = tmp_path / "schedule.json"
    plan = manifest("smoke", MODEL, None, "cuda")
    assert plan["device"] == "cuda"
    assert set(CUDA_FILES) <= plan["code"].keys()
    freeze(path, plan)
    with pytest.raises(ValueError, match="configuration mismatch"):
        freeze(path, manifest("smoke", MODEL, None, "cpu"))


def test_tree_conversion_rejects_incompatible_models() -> None:
    split = {
        "decision_type": "<=",
        "missing_type": "None",
        "threshold": 0.5,
        "split_feature": 2,
        "left_child": {"leaf_value": -0.25},
        "right_child": {"leaf_value": 1.0},
    }
    model = {
        "objective": "binary sigmoid:1",
        "num_tree_per_iteration": 1,
        "tree_info": [{"tree_structure": split}],
    }
    roots, nodes, values = _flatten(model, 3)
    assert roots.tolist() == [0] and nodes[0].tolist() == [2, 1, 2]
    assert values.tolist() == [0.5, -0.25, 1.0]
    with pytest.raises(ValueError, match="numeric"):
        _flatten(model, 2)
    split["missing_type"] = "Zero"
    with pytest.raises(ValueError, match="numeric"):
        _flatten(model, 3)


def _torch() -> Any:
    torch = pytest.importorskip("torch")
    if not torch.cuda.is_available():
        pytest.skip("requires CUDA")
    return torch


def test_cuda_teacher_matches_calibrated_cpu_on_real_positions() -> None:
    _torch()
    # The worker configures the bundled runtime before importing CuPy.
    if find_spec("cupy") is None:
        pytest.skip("requires CuPy")
    game = _table()
    rows = []
    for _ in range(48):
        rows.append(feature_vector(game, game.state.current_color()))
        game.play_tick()
    x = np.vstack(rows)
    cpu, gpu = GbdtModel.load(MODEL), CudaTeacher.load(MODEL)
    for sample in (x[:1], x[::3], x, np.pad(x, ((0, 0), (0, 1)))):
        np.testing.assert_allclose(gpu.predict(sample), cpu.predict(sample), rtol=0, atol=1e-13)
    with pytest.raises(ValueError):
        gpu.predict(x[:, :-1])


@pytest.mark.parametrize("graph", [True, False])
def test_cuda_training_and_scoring_preserve_menu_boundaries(graph: bool) -> None:
    torch = _torch()
    enc = graph_encoder()
    game = _table()
    obs, menus = [], []
    for _ in range(26):
        obs.append(graph_observation(game))
        menus.append(encode_actions(game, listed_actions(game)))
        game.play_tick()
    offsets = np.r_[0, np.cumsum([len(menu) for menu in menus])]
    x = np.stack(obs)
    actions = np.vstack(menus)
    cpu = enc.prepare(x, actions, offsets)
    forward = Forward(enc.layout, graph=graph, torch=torch, device="cuda")
    accelerator = CudaGraph(enc, forward)
    gpu = accelerator.encode(x, actions, offsets)
    for key in gpu._fields:
        value = getattr(gpu, key)
        assert value.is_cuda
        np.testing.assert_allclose(value.cpu().numpy(), getattr(cpu, key), atol=1e-6, rtol=1e-6)
    y = np.arange(len(actions), dtype=np.float32)
    w = np.ones(len(x), dtype=np.float32)
    batches = list(accelerator.batches(x, actions, offsets, y, w, 7))
    assert [len(item[0].globals) for item in batches] == [7, 7, 7, 5]
    for i, (batch, targets, _) in enumerate(batches):
        a, b = offsets[i * 7], offsets[min(i * 7 + 7, len(x))]
        np.testing.assert_array_equal(targets.cpu().numpy(), y[a:b])
        np.testing.assert_array_equal(batch.owner.cpu().numpy(), cpu.owner[a:b] - i * 7)
    model = GnnModel(
        enc.layout,
        initial_weights(enc.layout, 13),
        np.zeros(enc.layout.global_dim, np.float32),
        np.ones(enc.layout.global_dim, np.float32),
        graph=graph,
    )
    policy = CudaPolicy(model)
    actual = policy.predict(cpu, offsets)
    np.testing.assert_allclose(actual, model.predict(cpu, offsets), rtol=1e-4, atol=2e-6)
    np.testing.assert_allclose(np.add.reduceat(actual, offsets[:-1]), 1.0)
    with pytest.raises(ValueError):
        policy.predict(cpu, offsets[:-1])
