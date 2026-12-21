"""Rank the legal Actions in a Position by Win Probability."""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from math import fsum
from typing import Protocol, runtime_checkable

import numpy as np

from catan_coach.domain.position import Action, Observation, Position, Seat
from catan_coach.domain.prediction import FeatureMatrix, WinProbabilityModel


@dataclass(frozen=True, slots=True)
class Contribution:
    label: str
    delta: float


@dataclass(frozen=True, slots=True)
class RankedAction:
    action: Action
    win_probability: float
    loss: float
    reasons: tuple[Contribution, ...] = ()
    winning_line: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class Analysis:
    seat: Seat
    ranked: tuple[RankedAction, ...]

    @property
    def is_forced(self) -> bool:
        return len(self.ranked) == 1


@runtime_checkable
class ExplainingModel(WinProbabilityModel, Protocol):
    def explain(self, features: FeatureMatrix) -> tuple[tuple[Contribution, ...], ...]: ...


@runtime_checkable
class ChancePosition(Protocol):
    def weighted_observations(self, action: Action) -> tuple[tuple[float, Observation], ...]: ...


@dataclass(frozen=True, slots=True)
class Outcome:
    """An unscored observation or a known terminal payoff for the acting seat."""

    weight: float
    observation: Observation | None = None
    payoff: float | None = None

    def __post_init__(self) -> None:
        if (self.observation is None) == (self.payoff is None):
            raise ValueError("an outcome needs exactly one observation or terminal payoff")
        if self.payoff is not None and self.payoff not in (0.0, 1.0):
            raise ValueError("a terminal payoff must be zero or one")


@runtime_checkable
class OutcomePosition(Protocol):
    def weighted_outcomes(self, action: Action) -> tuple[Outcome, ...]: ...


def analyze(
    position: Position,
    model: WinProbabilityModel,
    *,
    explain: bool = True,
) -> Analysis:
    """Score every legal Action in one batched call to `model`.

    Actions that share a Win Probability are ordered by Action label
    (ascending) so the ranking is total and reproducible.
    """
    actions = position.legal_actions()
    if isinstance(position, OutcomePosition):
        groups = [position.weighted_outcomes(action) for action in actions]
    elif isinstance(position, ChancePosition):
        groups = [
            tuple(Outcome(w, row) for w, row in position.weighted_observations(action))
            for action in actions
        ]
    else:
        groups = [(Outcome(1.0, position.observation_after(action)),) for action in actions]
    rows = [r.observation for group in groups for r in group if r.observation is not None]
    predictions = np.empty(0, dtype=np.float64)
    explanations: tuple[tuple[Contribution, ...], ...] = ()
    if rows:
        observations = np.vstack(rows)
        predictions = model.predict(observations)
        if len(predictions) != len(rows):
            raise ValueError("predict() must return one probability per Observation")
        if explain and isinstance(model, ExplainingModel):
            explanations = model.explain(observations)
            if len(explanations) != len(rows):
                raise ValueError("explain() must return one reason list per Observation")
    by_label: dict[str, tuple[float, tuple[Contribution, ...]]] = {}
    index = 0
    for action, group in zip(actions, groups, strict=True):
        # Average after prediction and calibration, never average the feature vectors.
        total = fsum(outcome.weight for outcome in group)
        weighted = []
        reasons: tuple[Contribution, ...] = ()
        deltas: dict[str, float] = defaultdict(float)
        for outcome in group:
            if outcome.payoff is not None:
                weighted.append(outcome.weight * outcome.payoff)
                continue
            weighted.append(outcome.weight * float(predictions[index]))
            if explanations:
                if len(group) == 1:
                    reasons = explanations[index]
                else:
                    for reason in explanations[index]:
                        deltas[reason.label] += outcome.weight * reason.delta / total
            index += 1
        if deltas:
            reasons = tuple(
                Contribution(label, value)
                for label, value in sorted(deltas.items(), key=lambda pair: -abs(pair[1]))[:3]
            )
        by_label[action.label] = fsum(weighted) / total, reasons
    best = max(probability for probability, _ in by_label.values())
    ranked = sorted(
        (
            RankedAction(
                action=action,
                win_probability=by_label[action.label][0],
                loss=best - by_label[action.label][0],
                reasons=by_label[action.label][1],
            )
            for action in actions
        ),
        key=lambda row: (-row.win_probability, row.action.label),
    )
    return Analysis(seat=position.seat_to_act, ranked=tuple(ranked))
