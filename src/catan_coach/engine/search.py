"""Run Progressive Analysis on a Catanatron game without touching it."""

from __future__ import annotations

import random
from collections.abc import Callable, Iterator, Sequence
from typing import Protocol

import numpy as np
from catanatron.game import Game
from catanatron.models.enums import Action, ActionPrompt, ActionType
from catanatron.models.player import Color
from catanatron.state_functions import player_key

from catan_coach.domain.prediction import WinProbabilityModel
from catan_coach.domain.search import (
    Budget,
    SearchCache,
    Snapshot,
    progressive_search,
)
from catan_coach.engine.analysis_cache import model_key
from catan_coach.engine.chance import DICE, execute_outcome, outcomes, sample_hidden_cards
from catan_coach.engine.features import feature_vector
from catan_coach.engine.position import _copy_without_sharing_rng, action_label
from catan_coach.engine.scoring import rank_resolved
from catan_coach.engine.trades import listed_actions


class RootPolicy(Protocol):
    @property
    def cache_key(self) -> str: ...

    def priors(self, game: Game, actions: Sequence[Action]) -> dict[str, float]: ...


class _EngineState:
    def __init__(self, game: Game, model: WinProbabilityModel) -> None:
        self._game = game
        self._model = model
        self._actions = {action_label(action): action for action in listed_actions(game)}

    def seat(self) -> str:
        return str(self._game.state.current_color().name)

    def actions(self) -> tuple[str, ...]:
        # Engine trade/dev-card choices can come from sets. Seeded sampling
        # needs the same ordering in every interpreter process.
        return tuple(sorted(self._actions))

    def outcomes(self, action: str) -> tuple[tuple[str, float], ...] | None:
        engine_action = self._actions.get(action)
        if engine_action is None:
            return None
        return outcomes(self._game, engine_action, simulated=True)

    def step(self, action: str, rng: random.Random, outcome: str | None = None) -> _EngineState:
        clone = _copy_without_sharing_rng(self._game)
        rolled = random.Random(rng.randrange(1 << 30))
        clone.random = rolled
        clone.state.random = rolled
        engine_action = self._actions[action]
        if outcome is not None:
            execute_outcome(clone, engine_action, outcome, simulated=True)
        else:
            clone.execute(engine_action)
        return type(self)(clone, self._model)

    def winner(self) -> str | None:
        color = self._game.winning_color()
        return None if color is None else str(color.name)

    def priors(self) -> dict[str, float]:
        ranked = rank_resolved(self._game, self._model, explain=False, expand_knight=False)
        return {row.action.label: row.win_probability for row in ranked.ranked}

    def expected_payoffs(self, action: str, seats: tuple[str, ...]) -> dict[str, float] | None:
        engine_action = self._actions.get(action)
        if engine_action is None or engine_action.action_type != ActionType.ROLL:
            return None
        if not seats:
            return {}
        combined = {seat: 0.0 for seat in seats}
        pending: list[tuple[float, str, np.ndarray]] = []
        for total_str, weight in DICE:
            clone = _copy_without_sharing_rng(self._game)
            execute_outcome(clone, engine_action, total_str, simulated=True)
            _finish_discards(clone)
            winner = clone.winning_color()
            if winner is not None:
                winner_name = str(winner.name)
                for seat in seats:
                    if seat == winner_name:
                        combined[seat] += weight
                continue
            for seat in seats:
                pending.append((weight, seat, feature_vector(clone, Color[seat])))
        if pending:
            matrix = np.vstack([vector for _, _, vector in pending])
            predicted = self._model.predict(matrix)
            for (weight, seat, _), value in zip(pending, predicted, strict=True):
                combined[seat] += weight * float(value)
        return combined

    def value(self, seat: str) -> float:
        features = feature_vector(self._game, Color[seat]).reshape(1, -1)
        return float(self._model.predict(features)[0])


class _BatchedState(_EngineState):
    def batch_payoffs(
        self, children: dict[str, _EngineState], seats: tuple[str, ...]
    ) -> dict[str, dict[str, float]]:
        result: dict[str, dict[str, float]] = {}
        pending: list[tuple[str, str, np.ndarray]] = []
        for label, child in children.items():
            winner = child.winner()
            if winner is not None:
                result[label] = {seat: float(seat == winner) for seat in seats}
                continue
            result[label] = {}
            for seat in seats:
                pending.append((label, seat, feature_vector(child._game, Color[seat])))
        if pending:
            predictions = self._model.predict(np.vstack([row for _, _, row in pending]))
            for (label, seat, _), probability in zip(pending, predictions, strict=True):
                result[label][seat] = float(probability)
        return result


def _finish_discards(game: Game) -> None:
    """Resolve forced 7-roll discards deterministically by dropping most abundant cards."""
    while game.state.current_prompt == ActionPrompt.DISCARD and game.playable_actions:
        color = game.state.current_color()
        key = player_key(game.state, color)
        fields = game.state.player_state
        chosen = min(
            game.playable_actions,
            key=lambda act: (-int(fields.get(f"{key}_{act.value}_IN_HAND", 0)), str(act.value)),
        )
        game.execute(chosen)


def refine_position(
    game: Game,
    model: WinProbabilityModel,
    *,
    budget: Budget,
    clock: Callable[[], float],
    rng: random.Random,
    stop: Callable[[], bool],
    cache: SearchCache | None = None,
    position_id: str = "",
    batch_size: int = 4,
    max_depth: int = 200,
    max_nodes: int = 800_000,
    policy_width: int = 3,
    policy: RootPolicy | None = None,
) -> Iterator[Snapshot]:
    """Copy `game`, rank it with the model, then play forward.

    The caller's game and its random stream are not used again after the copy.
    A timed or immediate run stores its last snapshot. A stopped run does not,
    because that snapshot belongs to a Position that was cancelled.
    """
    # The same ply can later be reviewed with a custom offer that was not
    # present in its live policy shortlist.
    if cache is not None:
        position_id += f":{game.state.current_color().name}:{policy_width}:{max_depth}"
        if policy is not None:
            position_id += f":{policy.cache_key}"
        for action in game.playable_actions:
            if action.action_type == ActionType.OFFER_TRADE:
                position_id += f":{action_label(action)}"
    key = None if cache is None else cache.key(position_id, model_key(model), budget)
    if key is not None and cache is not None:
        cached = cache.get(key)
        if cached is not None:
            yield cached
            return

    clone = _copy_without_sharing_rng(game)
    analysis = rank_resolved(clone, model, explain=False)
    proofs = {r.action.label: r.winning_line for r in analysis.ranked if r.winning_line}
    priorities = None
    if budget.mode != "immediate" and not proofs:
        if policy is not None and len(analysis.ranked) > 1:
            priorities = policy.priors(clone, listed_actions(clone))
        sample_hidden_cards(clone, rng)
    prior = tuple((row.action.label, row.win_probability) for row in analysis.ranked)
    last: Snapshot | None = None
    engine = _BatchedState if getattr(model, "batch_search", False) else _EngineState
    for snapshot in progressive_search(
        engine(clone, model),
        root_seat=analysis.seat.name,
        prior=prior,
        priorities=priorities,
        winning_lines=proofs,
        budget=budget,
        clock=clock,
        rng=rng,
        stop=stop,
        batch_size=batch_size,
        max_depth=max_depth,
        max_nodes=max_nodes,
        policy_width=policy_width,
    ):
        last = snapshot
        yield snapshot
    if (
        key is not None
        and cache is not None
        and last is not None
        and not stop()
        and budget.mode != "continuous"
    ):
        cache.put(key, last)
