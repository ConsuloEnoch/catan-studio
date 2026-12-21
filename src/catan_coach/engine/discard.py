"""Evaluate entire discard baskets, from the discarding player's perspective."""

from __future__ import annotations

from collections.abc import Iterator
from functools import lru_cache
from itertools import islice

import numpy as np
from catanatron.game import Game
from catanatron.models.decks import (
    CITY_COST_FREQDECK,
    DEVELOPMENT_CARD_COST_FREQDECK,
    ROAD_COST_FREQDECK,
    SETTLEMENT_COST_FREQDECK,
)
from catanatron.models.enums import RESOURCES, Action, ActionPrompt, ActionType
from catanatron.state_functions import get_player_freqdeck

from catan_coach.domain.prediction import WinProbabilityModel
from catan_coach.engine.features import feature_vector, indices_of, uses_standard_layout
from catan_coach.engine.position import _copy_without_sharing_rng

_COSTS = (
    ("city", CITY_COST_FREQDECK),
    ("settlement", SETTLEMENT_COST_FREQDECK),
    ("development", DEVELOPMENT_CARD_COST_FREQDECK),
    ("road", ROAD_COST_FREQDECK),
)
Hand = tuple[int, ...]


def baskets(hand: Hand, count: int) -> Iterator[Hand]:
    """Yield each feasible multiset once, regardless of the order of clicks."""
    if count < 0 or count > sum(hand):
        return
    if len(hand) == 1:
        yield (count,)
        return
    tail = hand[1:]
    for take in range(max(0, count - sum(tail)), min(count, hand[0]) + 1):
        for rest in baskets(tail, count - take):
            yield (take, *rest)


def _cards(counts: Hand) -> list[str]:
    return [card for card, n in zip(RESOURCES, counts, strict=True) for _ in range(n)]


def _affordable(kept: Hand) -> list[str]:
    return [name for name, cost in _COSTS if all(h >= c for h, c in zip(kept, cost, strict=True))]


@lru_cache(maxsize=4)
def _hand_columns(n: int) -> tuple[tuple[int, ...], tuple[int, ...]]:
    return (
        indices_of([f"P0_{r}_IN_HAND" for r in RESOURCES], n),
        indices_of([f"BANK_{r}" for r in RESOURCES], n),
    )


def _scores(
    game: Game, hand: Hand, count: int, model: WinProbabilityModel
) -> Iterator[tuple[Hand, float]]:
    # Replay one complete discard to account for phase, hand total, and next seat.
    # For fixed count the only changing columns are P0 resources and bank inventories.
    actor = game.state.current_color()
    clone = _copy_without_sharing_rng(game)
    for r in _cards(next(baskets(hand, count))):
        clone.execute(Action(actor, ActionType.DISCARD_RESOURCE, r))
    base = feature_vector(clone, actor)
    own, bank = _hand_columns(len(game.state.colors))
    draws = baskets(hand, count)
    while chunk := list(islice(draws, 128)):
        rows = np.repeat(base[None, :], len(chunk), axis=0)
        drops = np.array(chunk)
        rows[:, own] = np.array(hand) - drops
        rows[:, bank] = np.array(game.state.resource_freqdeck) + drops
        for discard, prob in zip(chunk, model.predict(rows), strict=True):
            yield discard, float(prob)


def discard_advice(
    game: Game, model: WinProbabilityModel, *, fallback: bool
) -> dict[str, object] | None:
    state = game.state
    if state.current_prompt != ActionPrompt.DISCARD or state.current_player().is_bot:
        return None
    count = int(state.discard_counts[state.current_player_index])
    hand = tuple(int(n) for n in get_player_freqdeck(state, state.current_color()))
    if count <= 0 or count > sum(hand):
        return None
    heuristic = fallback or not uses_standard_layout(game)
    results = (
        ((drop, 0.0) for drop in baskets(hand, count))
        if heuristic
        else _scores(game, hand, count, model)
    )
    # Resolve tied or baseline estimates by what the retained hand can pay for.
    # No claim is made that the board currently permits these purchases.
    best: list[tuple[float, int, int, int, Hand]] = []
    checked = 0
    for drop, score in results:
        checked += 1
        kept = tuple(n - k for n, k in zip(hand, drop, strict=True))
        affordable = _affordable(kept)
        diversity = sum(v > 0 for v in kept)
        value = sum(sum(cost) for key, cost in _COSTS if key in affordable)
        item = (score, value, len(affordable), diversity, drop)
        if len(best) < 3 or item > best[-1]:
            best.append(item)
            best.sort(reverse=True)
            del best[3:]
    options = []
    for prob, _, _, _, drop in best:
        kept = tuple(n - k for n, k in zip(hand, drop, strict=True))
        options.append(
            {
                "discard": _cards(drop),
                "keep": _cards(kept),
                "affords": _affordable(kept),
                "win_probability": None if heuristic else prob,
            }
        )
    return {
        "state_index": len(state.action_records),
        "required": count,
        "combinations": checked,
        "options": options,
    }
