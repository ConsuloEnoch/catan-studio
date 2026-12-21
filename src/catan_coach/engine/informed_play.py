"""Optional exact resource information for Studio opponents only.

Exact resource ownership can guide these seats. The observer's own development
cards are the only private development identities used in decision making.
This adapter deliberately leaves frozen training teachers and the human
analysis/search interfaces unchanged.
"""

from __future__ import annotations

import random
from collections.abc import Sequence

import numpy as np
from catanatron.game import Game
from catanatron.models.enums import Action, ActionType
from catanatron.state_functions import (
    get_player_freqdeck,
    player_num_dev_cards,
    player_num_resource_cards,
)

from catan_coach.domain.prediction import WinProbabilityModel
from catan_coach.domain.search import Budget, progressive_search
from catan_coach.engine.chance import execute_outcome, outcomes, visible_payoff
from catan_coach.engine.coach_policy import select_coach_action
from catan_coach.engine.development_belief import DevelopmentBelief, belief, private_world
from catan_coach.engine.features import feature_vector
from catan_coach.engine.model_player import CORPUS_SEARCH_DEPTH, WinProbabilityPlayer, _choose
from catan_coach.engine.position import _copy_without_sharing_rng, action_label
from catan_coach.engine.scoring import rank_resolved
from catan_coach.engine.search import RootPolicy, _EngineState
from catan_coach.engine.tactical_solver import winning_lines
from catan_coach.engine.trades import listed_actions


def feasible_offer(game: Game, action: Action) -> bool:
    if action.action_type != ActionType.OFFER_TRADE:
        return True
    # Other players may still refuse. A physically impossible trade cannot help.
    return any(
        all(
            h >= ask
            for h, ask in zip(get_player_freqdeck(game.state, c), action.value[5:10], strict=True)
        )
        for c in game.state.colors
        if c != action.color
    )


def _card_values(
    game: Game, actions: Sequence[Action], model: WinProbabilityModel, evidence: DevelopmentBelief
) -> dict[str, float]:
    """Condition steals on the actual target, and integrate all possible hidden draws."""
    actor = game.state.current_color()
    result: dict[str, float] = {}
    pending: list[tuple[str, float, np.ndarray]] = []
    for action in actions:
        kind = action.action_type
        label = action_label(action)
        if kind == ActionType.PLAY_KNIGHT_CARD:
            after = _copy_without_sharing_rng(game)
            after.execute(action)
            payoff = visible_payoff(after, actor)
            if payoff is not None:
                result[label] = payoff
            else:
                choices = _card_values(after, after.playable_actions, model, evidence)
                if choices:
                    result[label] = max(choices.values())
            continue
        if kind not in (
            ActionType.MOVE_ROBBER,
            ActionType.PLAY_MONOPOLY,
            ActionType.BUY_DEVELOPMENT_CARD,
        ):
            continue
        chances: Sequence[tuple[str | None, float]]
        if kind == ActionType.BUY_DEVELOPMENT_CARD:
            chances = tuple(evidence.draw().items())
        else:
            chances = outcomes(game, action, simulated=True) or ((None, 1.0),)
        result[label] = 0.0
        for card, weight in chances:
            clone = _copy_without_sharing_rng(game)
            if card is None:
                clone.execute(action)
            else:
                execute_outcome(clone, action, card, simulated=kind == ActionType.MOVE_ROBBER)
            payoff = visible_payoff(clone, actor)
            if payoff is None:
                pending.append((label, weight, feature_vector(clone, actor)))
            else:
                result[label] += weight * payoff
    if pending:
        predictions = model.predict(np.vstack([row for _, _, row in pending]))
        for (label, weight, _), prediction in zip(pending, predictions, strict=True):
            result[label] += weight * float(prediction)
    return result


def informed_choice(
    game: Game,
    playable: list[Action],
    delegate: WinProbabilityPlayer,
    model: WinProbabilityModel,
    *,
    simulations: int,
    policy: RootPolicy | None,
    explore: bool,
) -> Action:
    state = game.state
    actor = state.current_color()
    if state.is_initial_build_phase:
        return delegate.decide(game, playable)
    if not any(
        player_num_resource_cards(state, c) or player_num_dev_cards(state, c)
        for c in state.colors
        if c != actor
    ):
        chosen = delegate.decide(game, playable)
        if chosen.action_type == ActionType.OFFER_TRADE:
            return next(a for a in playable if a.action_type == ActionType.END_TURN)
        return chosen
    menu = listed_actions(game)
    if len(menu) == 1:
        return menu[0]
    # Current game RNG, unknown card order and other players' actual VP cards
    # must never determine the deal used for search.
    rng = random.Random(f"studio-hands-v1/{len(state.action_records)}/{state.current_player_index}")
    info = belief(game, actor)
    world = private_world(game, info, rng)
    options = [a for a in menu if feasible_offer(world, a)]
    if len(options) == 1:
        return options[0]
    proofs = winning_lines(world)
    if proofs:
        chosen = min(proofs, key=lambda label: (len(proofs[label]), label))
        return next(a for a in options if action_label(a) == chosen)

    # Same value estimator as the public coach, with bot-only conditional odds.
    values = _card_values(world, options, model, info)
    if len(values) != len(options):
        base = rank_resolved(world, model, explain=False, expand_knight=False)
        for row in base.ranked:
            values.setdefault(row.action.label, row.win_probability)
    if simulations:
        prior = sorted(
            ((action_label(a), values[action_label(a)]) for a in options),
            key=lambda row: (-row[1], row[0]),
        )
        # The search tree already knows how to play inside a dealt world.
        # Do not shuffle the resource cards a second time at this root.
        final = list(
            progressive_search(
                _EngineState(world, model),
                root_seat=actor.name,
                prior=prior,
                priorities=policy.priors(world, options) if policy else None,
                budget=Budget("simulations", simulations=simulations),
                clock=lambda: 0.0,
                rng=rng,
                stop=lambda: False,
                batch_size=1,
                max_depth=CORPUS_SEARCH_DEPTH,
                policy_width=4,
            )
        )[-1]
        values = {line.action: line.win_probability for line in final.lines}
    if explore:
        return _choose(options, values, world, explore=True)
    return select_coach_action(world, options, values)
