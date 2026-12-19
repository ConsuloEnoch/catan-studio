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


def analyze(position: Position, model: WinProbabilityModel) -> Analysis:
    """Score every legal Action in one batched call to `model`.

    Actions that share a Win Probability are ordered by Action label
    (ascending) so the ranking is total and reproducible.
    """
    actions = position.legal_actions()
    if isinstance(position, ChancePosition):
        groups = [position.weighted_observations(action) for action in actions]
    else:
        groups = [((1.0, position.observation_after(action)),) for action in actions]
    observations = np.vstack([row for group in groups for _, row in group])
    win_probabilities = model.predict(observations)
    explanations: tuple[tuple[Contribution, ...], ...]
    if isinstance(model, ExplainingModel):
        explanations = model.explain(observations)
        if len(explanations) != len(observations):
            raise ValueError("explain() must return one reason list per Observation")
    else:
        explanations = tuple(() for _ in observations)
    if len(win_probabilities) != len(observations):
        raise ValueError("predict() must return one probability per Observation")
    by_label: dict[str, tuple[float, tuple[Contribution, ...]]] = {}
    start = 0
    for action, group in zip(actions, groups, strict=True):
        # Average after prediction and calibration, never average the feature vectors.
        total = fsum(weight for weight, _ in group)
        probability = (
            fsum(
                weight * float(win_probabilities[start + i]) for i, (weight, _) in enumerate(group)
            )
            / total
        )
        reasons = explanations[start]
        if len(group) > 1:
            deltas: dict[str, float] = defaultdict(float)
            for i, (weight, _) in enumerate(group):
                for reason in explanations[start + i]:
                    deltas[reason.label] += weight * reason.delta / total
            reasons = tuple(
                Contribution(label, value)
                for label, value in sorted(deltas.items(), key=lambda pair: -abs(pair[1]))[:3]
            )
        by_label[action.label] = probability, reasons
        start += len(group)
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
