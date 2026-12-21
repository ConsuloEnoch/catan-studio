"""Win Probabilities for Actions, with domestic trades scored after they resolve.

An offer does not change either hand until it is confirmed, and the Observation
has no pending-trade fields. Two offers therefore look alike after one ply.
The proposer is scored on the hand it would hold if the trade completed. It
does not read opponent hands. The responder, on their own turn, is scored on
the exchange of both hands.
"""

from __future__ import annotations

from collections.abc import Sequence

import numpy as np
from catanatron.game import Game
from catanatron.models.enums import Action as EngineAction
from catanatron.models.enums import ActionPrompt, ActionType
from catanatron.models.player import Color
from catanatron.state_functions import player_freqdeck_add, player_freqdeck_subtract

from catan_coach.domain.analysis import (
    Analysis,
    Contribution,
    ExplainingModel,
    RankedAction,
    analyze,
)
from catan_coach.domain.position import Action
from catan_coach.domain.prediction import WinProbabilityModel
from catan_coach.engine.features import feature_vector
from catan_coach.engine.position import EnginePosition, _copy_without_sharing_rng, action_label
from catan_coach.engine.tactical_solver import winning_lines
from catan_coach.engine.trades import listed_actions


def rank_resolved(
    game: Game,
    model: WinProbabilityModel,
    *,
    explain: bool = True,
    expand_knight: bool = True,
) -> Analysis:
    """One-ply Analysis, with offers and replies scored on the resolved hands."""
    base = analyze(EnginePosition(game), model, explain=explain)
    win_probabilities = {row.action.label: row.win_probability for row in base.ranked}
    reasons = {row.action.label: row.reasons for row in base.ranked}
    color = game.state.current_color()
    actions = listed_actions(game)
    offers = [a for a in actions if a.action_type == ActionType.OFFER_TRADE]
    if offers:
        matrix = np.vstack(
            [
                feature_vector(
                    _with_own_exchange(game, color, offer.value[:5], offer.value[5:10]),
                    color,
                )
                for offer in offers
            ]
        )
        explanations = _explain(model, matrix) if explain else tuple(() for _ in offers)
        for offer, probability, explanation in zip(
            offers, model.predict(matrix), explanations, strict=True
        ):
            label = action_label(offer)
            win_probabilities[label] = float(probability)
            reasons[label] = explanation
    if game.state.current_prompt == ActionPrompt.DECIDE_TRADE:
        _score_reply(game, model, color, win_probabilities, reasons, explain=explain)
    # The internal search prior asks for a single ply. Its terminal branches
    # already have exact payoffs and should not run another nested search.
    wins = winning_lines(game) if expand_knight else {}
    for label in wins:
        win_probabilities[label] = 1.0
        reasons[label] = ()
    if expand_knight:
        _expand_knight_actions(
            game, model, color, actions, win_probabilities, reasons, explain=explain
        )
    best = max(win_probabilities.values())
    ranked = tuple(
        sorted(
            (
                RankedAction(
                    Action(label),
                    probability,
                    best - probability,
                    reasons.get(label, ()),
                    wins.get(label, ()),
                )
                for label, probability in win_probabilities.items()
            ),
            key=lambda row: (
                not row.winning_line,
                len(row.winning_line),
                -row.win_probability,
                row.action.label.startswith("ACCEPT_TRADE"),
                row.action.label,
            ),
        )
    )
    return Analysis(seat=base.seat, ranked=tuple(ranked))


def _expand_knight_actions(
    game: Game,
    model: WinProbabilityModel,
    color: Color,
    actions: Sequence[EngineAction],
    win_probabilities: dict[str, float],
    reasons: dict[str, tuple[Contribution, ...]],
    *,
    explain: bool,
) -> None:
    for action in actions:
        if action.action_type != ActionType.PLAY_KNIGHT_CARD:
            continue
        label = action_label(action)
        clone = _copy_without_sharing_rng(game)
        clone.execute(action)
        if clone.winning_color() == color:
            win_probabilities[label] = 1.0
            continue
        if not clone.playable_actions:
            continue
        follow_up = analyze(EnginePosition(clone), model, explain=explain)
        best = follow_up.ranked[0]
        win_probabilities[label] = best.win_probability
        reasons[label] = best.reasons


def reply_helps(game: Game, model: WinProbabilityModel) -> bool:
    """True when accepting the pending trade raises this seat's Win Probability."""
    state = game.state
    if state.current_prompt != ActionPrompt.DECIDE_TRADE or state.current_trade is None:
        return False
    color = state.current_color()
    current = _probability(game, model, color)
    proposer = state.colors[state.current_turn_index]
    trade = state.current_trade
    resolved = _with_exchange(game, proposer, trade[:5], color, trade[5:10])
    return _probability(resolved, model, color) > current


def _score_reply(
    game: Game,
    model: WinProbabilityModel,
    color: Color,
    win_probabilities: dict[str, float],
    reasons: dict[str, tuple[Contribution, ...]],
    *,
    explain: bool = True,
) -> None:
    accept_label = None
    reject_label = None
    for label in win_probabilities:
        if label.startswith(ActionType.ACCEPT_TRADE.name):
            accept_label = label
        elif label.startswith(ActionType.REJECT_TRADE.name):
            reject_label = label
    if accept_label is None or reject_label is None or game.state.current_trade is None:
        return
    proposer = game.state.colors[game.state.current_turn_index]
    trade = game.state.current_trade
    resolved, explanation = _evaluation(
        _with_exchange(game, proposer, trade[:5], color, trade[5:10]),
        model,
        color,
        explain=explain,
    )
    reasons[accept_label] = explanation
    win_probabilities[accept_label] = resolved


def _probability(game: Game, model: WinProbabilityModel, color: Color) -> float:
    probability, _ = _evaluation(game, model, color, explain=False)
    return probability


def _evaluation(
    game: Game,
    model: WinProbabilityModel,
    color: Color,
    *,
    explain: bool = True,
) -> tuple[float, tuple[Contribution, ...]]:
    matrix = feature_vector(game, color).reshape(1, -1)
    explanation = _explain(model, matrix)[0] if explain else ()
    return float(model.predict(matrix)[0]), explanation


def _explain(
    model: WinProbabilityModel, matrix: np.ndarray
) -> tuple[tuple[Contribution, ...], ...]:
    if isinstance(model, ExplainingModel):
        explanations = model.explain(matrix)
        if len(explanations) != matrix.shape[0]:
            raise ValueError("explain() must return one reason list per Action")
        return explanations
    return tuple(() for _ in range(matrix.shape[0]))


def _with_own_exchange(
    game: Game,
    color: Color,
    offering: Sequence[int],
    asking: Sequence[int],
) -> Game:
    clone = _copy_without_sharing_rng(game)
    player_freqdeck_subtract(clone.state, color, list(offering))
    player_freqdeck_add(clone.state, color, list(asking))
    return clone


def _with_exchange(
    game: Game,
    proposer: Color,
    offering: Sequence[int],
    responder: Color,
    asking: Sequence[int],
) -> Game:
    clone = _with_own_exchange(game, proposer, offering, asking)
    player_freqdeck_subtract(clone.state, responder, list(asking))
    player_freqdeck_add(clone.state, responder, list(offering))
    return clone
