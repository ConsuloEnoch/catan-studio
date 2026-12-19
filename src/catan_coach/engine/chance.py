"""Chance distributions for evaluation, independent of a saved game's future draws."""

from __future__ import annotations

import random
from collections import Counter

from catanatron.game import Game
from catanatron.models.enums import DEVELOPMENT_CARDS, RESOURCES, Action, ActionRecord, ActionType
from catanatron.state_functions import player_key

Outcomes = tuple[tuple[str, float], ...]
DICE = tuple((str(total), (6 - abs(7 - total)) / 36) for total in range(2, 13))


def _hidden_pool(game: Game, *, development: bool) -> list[str]:
    """Face-down cards are exchangeable. Only counts, never ownership, enter the odds."""
    state = game.state
    cards = DEVELOPMENT_CARDS if development else RESOURCES
    pool = list(state.development_listdeck) if development else []
    for color in state.colors:
        if color != state.current_color():
            key = player_key(state, color)
            for card in cards:
                pool.extend([card] * state.player_state[f"{key}_{card}_IN_HAND"])
    return sorted(pool)


def sample_hidden_cards(game: Game, rng: random.Random) -> None:
    """Deal a plausible world to a private search copy, preserving public hand sizes."""
    state = game.state
    for development in (True, False):
        pool = _hidden_pool(game, development=development)
        reserved: dict[int, list[str]] = {}
        if not development and state.is_resolving_trade:
            # Preserve public commitments, without giving search access to the
            # rest of the proposer's hand or other responders' resource types.
            for i, color in enumerate(state.colors):
                if color == state.current_color():
                    continue
                if i == state.current_turn_index:
                    quantities = state.current_trade[:5]
                elif state.acceptees[i]:
                    quantities = state.current_trade[5:10]
                else:
                    continue
                reserved[i] = [
                    card for card, n in zip(RESOURCES, quantities, strict=True) for _ in range(n)
                ]
                for card in reserved[i]:
                    pool.remove(card)
        rng.shuffle(pool)
        cards = DEVELOPMENT_CARDS if development else RESOURCES
        for i, color in enumerate(state.colors):
            if color == state.current_color():
                continue
            key = player_key(state, color)
            fields = state.player_state
            count = sum(fields[f"{key}_{card}_IN_HAND"] for card in cards)
            known = reserved.get(i, [])
            assigned = Counter(known)
            assigned.update(pool.pop() for _ in range(count - len(known)))
            for card in cards:
                fields[f"{key}_{card}_IN_HAND"] = assigned[card]
                if development and card != "VICTORY_POINT":
                    fields[f"{key}_{card}_OWNED_AT_START"] = assigned[card] > 0
            if development:
                fields[f"{key}_ACTUAL_VICTORY_POINTS"] = (
                    fields[f"{key}_VICTORY_POINTS"] + assigned["VICTORY_POINT"]
                )
        if development:
            state.development_listdeck = pool


def outcomes(game: Game, action: Action, *, simulated: bool = False) -> Outcomes | None:
    """At the root use all unknown cards. Inside a sampled world draw without replacement."""
    if action.action_type == ActionType.ROLL:
        return DICE
    if action.action_type == ActionType.BUY_DEVELOPMENT_CARD:
        pool = (
            game.state.development_listdeck if simulated else _hidden_pool(game, development=True)
        )
    elif action.action_type == ActionType.MOVE_ROBBER and action.value[1] is not None:
        if simulated:
            from catanatron.state_functions import player_deck_to_array

            pool = player_deck_to_array(game.state, action.value[1])
        else:
            pool = _hidden_pool(game, development=False)
    else:
        return None
    return tuple((card, count / len(pool)) for card, count in sorted(Counter(pool).items()))


def execute_outcome(game: Game, action: Action, outcome: str, *, simulated: bool = False) -> None:
    """Apply one weighted outcome to a copy. Only one-ply observations can use pooled cards."""
    state = game.state
    if action.action_type == ActionType.ROLL:
        total = int(outcome)
        record = ActionRecord(action, (total // 2, total - total // 2))
    else:
        if not simulated:
            # The immediate evaluator only observes remaining deck/hand counts.
            # Make this possible card available without consulting its true location.
            if action.action_type == ActionType.BUY_DEVELOPMENT_CARD:
                state.development_listdeck[-1] = outcome
            else:
                key = player_key(state, action.value[1])
                hand = state.player_state
                slot = next(f"{key}_{r}_IN_HAND" for r in RESOURCES if hand[f"{key}_{r}_IN_HAND"])
                hand[slot] -= 1
                hand[f"{key}_{outcome}_IN_HAND"] += 1
        record = ActionRecord(action, outcome)
    game.execute(action, action_record=record)
