"""The policy scores menu *intents*, never seats' hidden outcomes or illegal offers."""

# ruff: noqa: E402

from __future__ import annotations

import io
import json
import random
from dataclasses import replace
from pathlib import Path
from typing import Any

import numpy as np
import pytest

pytestmark = pytest.mark.engine

Game = pytest.importorskip("catanatron").Game
ValueFunctionPlayer = pytest.importorskip("catanatron.players.value").ValueFunctionPlayer
enums = pytest.importorskip("catanatron.models.enums")
Action, ActionType = enums.Action, enums.ActionType

from catan_coach.engine.action_encoding import ACTION_TYPES, encode_actions
from catan_coach.engine.board import corpus_map
from catan_coach.engine.chance import sample_hidden_cards
from catan_coach.engine.corpus import COLORS
from catan_coach.engine.features import feature_vector
from catan_coach.engine.graph_features import graph_encoder, graph_observation, schema_id
from catan_coach.engine.graph_policy import GraphPolicy
from catan_coach.engine.position import _copy_without_sharing_rng
from catan_coach.engine.trades import listed_actions
from catan_coach.models.gnn import Forward, initial_weights, probabilities
from catan_coach.models.gnn_model import GnnModel
from catan_coach.models.train_gnn import evaluate_policy, train_policy


def game(seed: int = 311) -> Any:
    return Game([ValueFunctionPlayer(c) for c in COLORS], seed=seed, catan_map=corpus_map(seed))


def model(graph: bool = True) -> GnnModel:
    layout = graph_encoder().layout
    return GnnModel(
        layout,
        initial_weights(layout, 2),
        np.zeros(layout.global_dim, np.float32),
        np.ones(layout.global_dim, np.float32),
        graph=graph,
    )


def test_graph_input_topology_and_missing_port_distances() -> None:
    g = game()
    enc = graph_encoder()
    old = feature_vector(g, g.state.current_color())
    x = graph_observation(g)
    assert x.shape == (1320,)
    assert x.dtype == np.float32 and np.isfinite(x).all()
    assert np.isinf(old[enc.distance]).all() and not x[enc.distance].any()
    np.testing.assert_array_equal(x[enc.raw_width : enc.context_start], np.ones(24))
    np.testing.assert_array_equal(
        x[:1190][np.isfinite(old)], old[np.isfinite(old)].astype(np.float32)
    )
    np.testing.assert_array_equal(g.state.board.map.tiles_by_id[0].number or 0, x[enc.dice_start])
    assert (enc.layout.node_tile.sum(0) == 6).all()
    assert (enc.node_port.sum(0) == 2).all()
    assert (np.bincount(enc.layout.edge_index.ravel())[:72] == 2).all()
    assert len(ACTION_TYPES) == 18
    three = Game([ValueFunctionPlayer(c) for c in COLORS[:3]], seed=3)
    with pytest.raises(ValueError):
        graph_observation(three)


def test_action_encoding_preserves_parameters_and_ignores_outcomes() -> None:
    g = game()
    c = g.state.current_color()
    victim = g.state.colors[(g.state.colors.index(c) + 2) % 4]
    tile = next(iter(g.state.board.map.land_tiles))
    offer = (0, 1, 0, 0, 0, 0, 0, 0, 1, 0)
    trade = (*offer, g.state.colors.index(c))
    examples = {
        ActionType.BUILD_CITY: 0,
        ActionType.BUILD_SETTLEMENT: 0,
        ActionType.BUILD_ROAD: (1, 0),
        ActionType.MOVE_ROBBER: (tile, victim),
        ActionType.DISCARD_RESOURCE: "WOOD",
        ActionType.PLAY_MONOPOLY: "BRICK",
        ActionType.PLAY_YEAR_OF_PLENTY: ("ORE", "ORE"),
        ActionType.MARITIME_TRADE: ("ORE", "ORE", None, None, "BRICK"),
        ActionType.OFFER_TRADE: offer,
        ActionType.ACCEPT_TRADE: trade,
        ActionType.REJECT_TRADE: trade,
        ActionType.CONFIRM_TRADE: (*offer, victim),
    }
    ex = encode_actions(g, [Action(c, kind, examples.get(kind)) for kind in ActionType])
    assert ex.shape == (18, 15) and ex.dtype == np.int16
    assert tuple(ex[ACTION_TYPES.index("BUILD_ROAD"), 1:3]) == (0, 1)
    assert ex[ACTION_TYPES.index("MOVE_ROBBER"), 4] == 2
    assert ex[ACTION_TYPES.index("CONFIRM_TRADE"), 4] == 2
    assert ex[ACTION_TYPES.index("PLAY_YEAR_OF_PLENTY"), 14] == 2
    for kind, value in [(ActionType.ROLL, (4, 5)), (ActionType.BUY_DEVELOPMENT_CARD, "KNIGHT")]:
        encoded = encode_actions(g, [Action(c, kind, value)])[0]
        assert np.array_equal(encoded, ex[ACTION_TYPES.index(kind.name)])
    with pytest.raises(ValueError, match="duplicate"):
        encode_actions(g, [Action(c, ActionType.BUILD_ROAD, pair) for pair in ((0, 1), (1, 0))])


def test_actor_encoding_is_seat_relative() -> None:
    g = game()
    g.state.current_player_index = 2
    g.state.current_turn_index = 0
    c = g.state.current_color()
    offer = (1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0)
    encoded = encode_actions(g, [Action(c, ActionType.ACCEPT_TRADE, offer)])
    assert encoded[0, 4] == 2
    assert graph_observation(g)[graph_encoder().context_start + 2] == 1
    shifted = Game(
        [ValueFunctionPlayer(c) for c in reversed(COLORS)], seed=311, catan_map=corpus_map(311)
    )
    shifted.state.current_player_index = 2
    shifted.state.current_turn_index = 0
    np.testing.assert_array_equal(graph_observation(g), graph_observation(shifted))


def test_hidden_hands_do_not_change_policy() -> None:
    g = game()
    for _ in range(85):
        g.play_tick()
    copy = _copy_without_sharing_rng(g)
    sample_hidden_cards(copy, random.Random(33))
    np.testing.assert_array_equal(graph_observation(g), graph_observation(copy))
    policy = GraphPolicy(model())
    assert policy.priors(g, listed_actions(g)) == policy.priors(copy, listed_actions(copy))


def test_scores_are_order_invariant_and_checkpoint_is_bound_to_schema(tmp_path: Path) -> None:
    g = game()
    g.play_tick()
    enc = graph_encoder()
    policy = GraphPolicy(model())
    actions = listed_actions(g)
    expected = policy.priors(g, actions)
    assert sum(expected.values()) == pytest.approx(1)
    assert policy.priors(g, actions[::-1]) == pytest.approx(expected, abs=1e-6)
    x = graph_observation(g)[None, :]
    raw = encode_actions(g, actions)
    offsets = np.array([0, len(raw)])
    batch = enc.prepare(x, raw, offsets)
    reversed_refs = batch.refs.copy()
    reversed_refs[:, :2] = reversed_refs[:, 1::-1]
    np.testing.assert_allclose(
        policy.model.predict(replace(batch, refs=reversed_refs), offsets),
        policy.model.predict(batch, offsets),
        atol=1e-7,
    )
    path = tmp_path / "模型.npz"
    policy.model.save(path)
    restored = GraphPolicy.load(path)
    assert restored.cache_key == policy.cache_key
    assert policy.cache_key != GraphPolicy(model(False)).cache_key
    assert expected == restored.priors(g, actions)
    other = replace(enc.layout, schema="changed")
    with pytest.raises(ValueError, match="schema"):
        GnnModel.from_bytes(path.read_bytes(), other)
    with pytest.raises(ValueError):
        GraphPolicy.from_bytes(b"not a policy")
    invalid = io.BytesIO()
    np.savez(invalid, x=np.zeros(3))
    with pytest.raises(ValueError):
        GraphPolicy.from_bytes(invalid.getvalue())


def _data(path: Path, seed: int) -> None:
    obs = []
    candidates: list[np.ndarray] = []
    offsets = [0]
    target: list[float] = []
    g = game(seed)
    for i in range(8):
        obs.append(graph_observation(g))
        choices = encode_actions(g, listed_actions(g))
        candidates.extend(choices)
        y = np.zeros(len(choices), np.float32)
        if i == 2:
            y[:2] = 0.5
        elif i != 4:
            y[0] = 1
        target.extend(y)
        offsets.append(len(candidates))
        g.play_tick()
    np.savez_compressed(
        path,
        observations=obs,
        actions=candidates,
        offsets=offsets,
        targets=target,
        weights=np.r_[0, np.ones(7)],
        schema=schema_id(),
    )


@pytest.mark.parametrize("graph", [True, False])
def test_training_and_cpu_portability(tmp_path: Path, graph: bool) -> None:
    torch = pytest.importorskip("torch")
    torch.set_num_threads(1)
    train, dev, out = (tmp_path / p for p in ("train.npz", "dev.npz", "result.npz"))
    _data(train, 100)
    _data(dev, 101)
    info = train_policy([train], [dev], out, epochs=2, batch_size=3, device="cpu", graph=graph)
    json.dumps(info, allow_nan=False)
    assert info["training_count"] == 6
    assert 100000 < info["parameters"] < 200000
    assert info["dev_loss"] == min(row["dev_loss"] for row in info["history"])
    assert info["dev_loss"] == pytest.approx(evaluate_policy([dev], out)["loss"], abs=1e-5)
    encoder = graph_encoder()
    learned = GraphPolicy.load(out).model
    assert learned.graph is graph
    forward = Forward(encoder.layout, graph=graph, torch=torch)
    with np.load(dev, allow_pickle=False) as shard:
        offsets = shard["offsets"]
        batch = encoder.prepare(shard["observations"], shard["actions"], offsets)
        w = {k: torch.tensor(v) for k, v in learned.weights.items()}
        logits = forward(w, batch, torch.tensor(learned.mean), torch.tensor(learned.std)).numpy()
        np.testing.assert_allclose(
            probabilities(logits, offsets), learned.predict(batch, offsets), rtol=2e-5, atol=1e-6
        )
    with pytest.raises(ValueError, match="distinct"):
        train_policy([train], [train], out)
    with pytest.raises(ValueError, match="distinct"):
        train_policy([train], [dev], dev)
