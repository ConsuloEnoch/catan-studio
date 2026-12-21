"""Catanatron adapter for the Position port."""

from __future__ import annotations

import random
from collections.abc import Iterator
from pathlib import Path

from catanatron import Game
from catanatron.models.enums import Action as EngineAction
from catanatron.models.enums import ActionType

from catan_coach.domain.analysis import Analysis, Outcome
from catan_coach.domain.position import Action, Observation, Seat
from catan_coach.domain.prediction import WinProbabilityModel
from catan_coach.engine.chance import execute_outcome, monopoly_worlds, outcomes, visible_payoff
from catan_coach.engine.features import feature_vector
from catan_coach.engine.trades import listed_actions


def action_label(action: EngineAction) -> str:
    name = str(action.action_type.name)
    if action.value is None:
        return name
    return f"{name} {action.value}"


def _copy_without_sharing_rng(game: Game) -> Game:
    clone = game.copy()
    rng = random.Random(len(game.state.action_records))
    clone.random = rng
    clone.state.random = rng
    return clone


class EnginePosition:
    def __init__(self, game: Game) -> None:
        self._game = game
        actions = listed_actions(game)
        self._engine_actions = {action_label(action): action for action in actions}
        if len(self._engine_actions) != len(actions):
            raise ValueError("duplicate Action labels in Position")

    @property
    def seat_to_act(self) -> Seat:
        return Seat(self._game.state.current_color().name)

    def legal_actions(self) -> tuple[Action, ...]:
        return tuple(Action(label) for label in self._engine_actions)

    @property
    def num_players(self) -> int:
        return len(self._game.state.colors)

    def observation(self) -> Observation:
        return feature_vector(self._game, self._game.state.current_color())

    def observation_after(self, action: Action) -> Observation:
        rows = self.weighted_observations(action)
        if len(rows) == 1:
            return rows[0][1]
        # The single-observation port is used by callers requesting one example.
        rng = random.Random(len(self._game.state.action_records))
        return rng.choices(rows, weights=[weight for weight, _ in rows])[0][1]

    def weighted_observations(self, action: Action) -> tuple[tuple[float, Observation], ...]:
        actor = self._game.state.current_color()
        return tuple((w, feature_vector(g, actor)) for w, g in self._successors(action))

    def weighted_outcomes(self, action: Action) -> tuple[Outcome, ...]:
        """Exact terminal branches bypass both prediction and explanation."""
        actor = self._game.state.current_color()
        result = []
        for weight, game in self._successors(action):
            payoff = visible_payoff(game, actor)
            if payoff is None:
                result.append(Outcome(weight, feature_vector(game, actor)))
            else:
                result.append(Outcome(weight, payoff=payoff))
        return tuple(result)

    def _successors(self, action: Action) -> Iterator[tuple[float, Game]]:
        engine_action = self._engine_actions[action.label]
        if engine_action.action_type == ActionType.PLAY_MONOPOLY:
            yield from monopoly_worlds(self._game, engine_action)
            return
        possible = outcomes(self._game, engine_action)
        if not possible:
            clone = _copy_without_sharing_rng(self._game)
            clone.execute(engine_action)
            yield 1.0, clone
            return
        for outcome, weight in possible:
            clone = _copy_without_sharing_rng(self._game)
            execute_outcome(clone, engine_action, outcome)
            yield weight, clone

    def analyze(self, model: WinProbabilityModel) -> Analysis:
        from catan_coach.engine.scoring import rank_resolved

        return rank_resolved(self._game, model)

    def write_png(self, path: Path) -> Path:
        from catan_coach.engine.render import write_position_png

        return write_position_png(self._game, path)
