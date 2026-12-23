"""Chance distributions for evaluation, independent of a saved game's future draws."""

from __future__ import annotations

import random
from collections import Counter
from collections.abc import Iterator

from catanatron.game import Game
from catanatron.models.decks import (
    freqdeck_from_listdeck,
    starting_devcard_bank,
    starting_resource_bank,
)
from catanatron.models.enums import DEVELOPMENT_CARDS, RESOURCES, Action, ActionRecord, ActionType
from catanatron.models.player import Color
from catanatron.state_functions import (
    get_actual_victory_points,
    get_visible_victory_points,
    player_key,
)

Outcomes = tuple[tuple[str, float], ...]
DICE = tuple((str(total), (6 - abs(7 - total)) / 36) for total in range(2, 13))


def _hidden_pool(game: Game, *, development: bool, observer: Color | None) -> list[str]:
    """Face-down cards are exchangeable. Only counts, never ownership, enter the odds."""
    state = game.state
    cards = DEVELOPMENT_CARDS if development else RESOURCES
    pool = list(state.development_listdeck) if development else []
    for color in state.colors:
        if color != observer:
            key = player_key(state, color)
            for card in cards:
                pool.extend([card] * state.player_state[f"{key}_{card}_IN_HAND"])
    return sorted(pool)


def sample_hidden_cards(
    game: Game,
    rng: random.Random,
    *,
    resources_only: bool = False,
) -> None:
    """Deal a plausible world to a private search copy, preserving public hand sizes."""
    deal_for_viewer(game, rng, game.state.current_color(), resources_only=resources_only)


def deal_for_viewer(
    game: Game, rng: random.Random, observer: Color | None, *, resources_only: bool = False
) -> None:
    """Shuffle unknown ownership on a private copy. None means a public spectator."""
    state = game.state
    for development in (False,) if resources_only else (True, False):
        if observer is not None:
            pool = _hidden_pool(game, development=development, observer=observer)
        elif development:
            # The whole table knows the played cards, not which seat drew each
            # remaining card. Do not consult the authoritative deck or its order.
            pool = list(starting_devcard_bank())
            for color in state.colors:
                key = player_key(state, color)
                for card in DEVELOPMENT_CARDS:
                    for _ in range(state.player_state[f"{key}_PLAYED_{card}"]):
                        pool.remove(card)
        else:
            # Resource bank changes can reveal private discards. A shared
            # estimate draws from the whole supply using only public hand sizes.
            pool = [
                r
                for r, n in zip(RESOURCES, starting_resource_bank(), strict=True)
                for _ in range(n)
            ]
        reserved: dict[int, list[str]] = {}
        if not development and state.is_resolving_trade:
            # Preserve public commitments, without giving search access to the
            # rest of the proposer's hand or other responders' resource types.
            for i, color in enumerate(state.colors):
                if color == observer:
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
            if color == observer:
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
        elif observer is None:
            state.resource_freqdeck = freqdeck_from_listdeck(pool)


def monopoly_worlds(game: Game, action: Action) -> Iterator[tuple[float, Game]]:
    """Integrate the rivals' resulting hand counts over plausible resource deals.

    Use the same deterministic set of deals for every resource. A real steal
    from the saved hands would reveal which rivals hold the named resource.
    Equal public results need only one model evaluation.
    """
    draws = 8
    rng = random.Random(len(game.state.action_records))
    keys = [player_key(game.state, c) for c in game.state.colors if c != action.color]
    worlds: dict[tuple[int, ...], Game] = {}
    counts: Counter[tuple[int, ...]] = Counter()
    for _ in range(draws):
        clone = game.copy()
        clone.random = clone.state.random = rng
        sample_hidden_cards(clone, rng, resources_only=True)
        amounts = tuple(int(clone.state.player_state[f"{k}_{action.value}_IN_HAND"]) for k in keys)
        counts[amounts] += 1
        if amounts not in worlds:
            clone.execute(action)
            worlds[amounts] = clone
    for amounts, world in worlds.items():
        yield counts[amounts] / draws, world


def visible_payoff(game: Game, actor: Color) -> float | None:
    """A hypothetical branch may use our exact score but only rivals' public scores."""
    if get_actual_victory_points(game.state, actor) >= game.vps_to_win:
        return 1.0
    if any(
        get_visible_victory_points(game.state, color) >= game.vps_to_win
        for color in game.state.colors
        if color != actor
    ):
        return 0.0
    return None


def outcomes(game: Game, action: Action, *, simulated: bool = False) -> Outcomes | None:
    """At the root use all unknown cards. Inside a sampled world draw without replacement."""
    if action.action_type == ActionType.ROLL:
        return DICE
    if action.action_type == ActionType.BUY_DEVELOPMENT_CARD:
        pool = (
            game.state.development_listdeck
            if simulated
            else _hidden_pool(game, development=True, observer=action.color)
        )
    elif action.action_type == ActionType.MOVE_ROBBER and action.value[1] is not None:
        if simulated:
            from catanatron.state_functions import player_deck_to_array

            pool = player_deck_to_array(game.state, action.value[1])
        else:
            pool = _hidden_pool(game, development=False, observer=action.color)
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
