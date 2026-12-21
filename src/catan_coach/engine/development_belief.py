"""Development-card beliefs using only the observer's hand and public counters."""

from __future__ import annotations

import random
from collections import Counter
from dataclasses import dataclass
from itertools import product
from math import comb, prod
from typing import TypedDict

from catanatron.game import Game
from catanatron.models.decks import starting_devcard_bank
from catanatron.models.enums import DEVELOPMENT_CARDS, VICTORY_POINT, ActionType
from catanatron.models.player import Color
from catanatron.state_functions import (
    get_dev_cards_in_hand,
    get_played_dev_cards,
    get_visible_victory_points,
    player_key,
    player_num_dev_cards,
)

from catan_coach.engine.position import _copy_without_sharing_rng


@dataclass(frozen=True)
class DevelopmentBelief:
    # One slot per opponent followed by the undrawn pile.
    opponents: tuple[Color, ...]
    sizes: tuple[int, ...]
    ordinary: tuple[str, ...]
    allocations: tuple[tuple[int, ...], ...]
    weights: tuple[int, ...]

    def probabilities(self, index: int) -> dict[str, float]:
        """P(at least one copy of each type), conditional on no winner so far."""
        size = self.sizes[index]
        total = sum(self.weights)
        vp_counts: Counter[int] = Counter()
        for allocation, w in zip(self.allocations, self.weights, strict=True):
            vp_counts[allocation[index]] += w
        n = len(self.ordinary)
        result = {VICTORY_POINT: 1 - vp_counts[0] / total}
        for card in DEVELOPMENT_CARDS:
            if card == VICTORY_POINT:
                continue
            other = n - self.ordinary.count(card)
            miss = sum(
                w * comb(other, size - vp) / comb(n, size - vp) for vp, w in vp_counts.items()
            )
            result[card] = max(0.0, 1 - miss / total)
        return result

    def draw(self) -> dict[str, float]:
        """Marginal next-card distribution over public possibilities, not the actual deck."""
        if not self.sizes[-1]:
            return {}
        vp = sum(a[-1] * w for a, w in zip(self.allocations, self.weights, strict=True))
        chance = vp / (sum(self.weights) * self.sizes[-1])
        result = {VICTORY_POINT: chance} if chance else {}
        if chance < 1:
            for card, count in Counter(self.ordinary).items():
                result[card] = (1 - chance) * count / len(self.ordinary)
        return result


def belief(game: Game, viewer: Color) -> DevelopmentBelief:
    state = game.state
    pool = Counter(starting_devcard_bank())
    for card in DEVELOPMENT_CARDS:
        pool[card] -= int(get_dev_cards_in_hand(state, viewer, card))
        if card != VICTORY_POINT:
            pool[card] -= sum(int(get_played_dev_cards(state, c, card)) for c in state.colors)
    opponents = tuple(c for c in state.colors if c != viewer)
    hands = tuple(int(player_num_dev_cards(state, c)) for c in opponents)
    deck = sum(pool.values()) - sum(hands)
    if deck < 0 or any(count < 0 for count in pool.values()):
        raise ValueError("inconsistent public development counts")
    sizes = (*hands, deck)
    vps = pool.pop(VICTORY_POINT)
    # Placing the remaining VP cards among the anonymous slots is a small
    # multivariate hypergeometric distribution. A nonterminal opponent cannot
    # already be holding enough hidden points to win.
    limits = [
        min(n, vps, max(0, int(game.vps_to_win) - int(get_visible_victory_points(state, c)) - 1))
        for c, n in zip(opponents, hands, strict=True)
    ]
    allocations = []
    weights = []
    for cards in product(*(range(n + 1) for n in limits)):
        left = vps - sum(cards)
        if 0 <= left <= deck:
            distribution = (*cards, left)
            allocations.append(distribution)
            weights.append(prod(comb(n, k) for n, k in zip(sizes, distribution, strict=True)))
    if not weights:
        raise ValueError("no feasible development-card allocation")
    return DevelopmentBelief(
        opponents, sizes, tuple(pool.elements()), tuple(allocations), tuple(weights)
    )


class DevelopmentEstimate(TypedDict):
    color: str
    count: int
    at_least_one: dict[str, float]


def estimates(game: Game) -> list[DevelopmentEstimate]:
    """Only publish estimates for a human acting in a live position."""
    state = game.state
    if state.current_player().is_bot or game.winning_color() is not None:
        return []
    info = belief(game, state.current_color())
    return [
        {"color": color.value, "count": info.sizes[i], "at_least_one": info.probabilities(i)}
        for i, color in enumerate(info.opponents)
        if info.sizes[i]
    ]


def private_world(game: Game, info: DevelopmentBelief, rng: random.Random) -> Game:
    """Bot-only simulation with exact resources and independently sampled development cards."""
    clone = _copy_without_sharing_rng(game)
    st = clone.state
    assigned = rng.choices(info.allocations, weights=info.weights, k=1)[0]
    pool = list(info.ordinary)
    rng.shuffle(pool)
    # A responder may be acting while the proposer has just bought a card.
    bought: Counter[Color] = Counter()
    for record in reversed(st.action_records):
        if record.action.action_type == ActionType.END_TURN:
            break
        if record.action.action_type == ActionType.BUY_DEVELOPMENT_CARD:
            bought[record.action.color] += 1
    for i, color in enumerate(info.opponents):
        key = player_key(st, color)
        hand = [pool.pop() for _ in range(info.sizes[i] - assigned[i])]
        hand.extend([VICTORY_POINT] * assigned[i])
        rng.shuffle(hand)
        old = hand[bought[color] :]
        for card in DEVELOPMENT_CARDS:
            st.player_state[f"{key}_{card}_IN_HAND"] = hand.count(card)
            if card != VICTORY_POINT:
                st.player_state[f"{key}_{card}_OWNED_AT_START"] = card in old
        st.player_state[f"{key}_ACTUAL_VICTORY_POINTS"] = (
            int(get_visible_victory_points(st, color)) + assigned[i]
        )
    pool.extend([VICTORY_POINT] * assigned[-1])
    rng.shuffle(pool)
    st.development_listdeck = pool
    return clone
