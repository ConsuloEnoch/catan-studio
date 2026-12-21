"""How a Policy turns scored Actions into one choice.

Win Probability stays what the model reported. These functions only choose.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass

# Modest weights keep production pips dominant while rewarding full resource
# coverage on the second settlement and avoiding extreme overvaluation of ports.
_DISTINCT_RESOURCE_WEIGHT = 1.0
_NEW_RESOURCE_WEIGHT = 1.5
_GENERIC_PORT_BONUS = 1.0
_SPECIFIC_PORT_BASE_BONUS = 0.5
_SPECIFIC_PORT_PIP_BONUS = 0.25
_ROAD_PIP_TIEBREAK = 0.05


@dataclass(frozen=True, slots=True)
class OpeningSpot:
    """Board-derived summary of one legal initial settlement intersection."""

    label: str
    pips: int
    distinct_resources: int
    new_resources: int = 0
    port: str | None = None
    matching_port_pips: int = 0
    best_road_pips: int = 0


def opening_spot_score(spot: OpeningSpot) -> float:
    """Score an initial settlement from board production, diversity, and port synergy."""
    port_bonus = 0.0
    if spot.port == "3:1":
        port_bonus = _GENERIC_PORT_BONUS
    elif spot.port is not None:
        port_bonus = _SPECIFIC_PORT_BASE_BONUS + _SPECIFIC_PORT_PIP_BONUS * spot.matching_port_pips
    return (
        spot.pips
        + _DISTINCT_RESOURCE_WEIGHT * spot.distinct_resources
        + _NEW_RESOURCE_WEIGHT * spot.new_resources
        + port_bonus
        + _ROAD_PIP_TIEBREAK * spot.best_road_pips
    )


def rank_opening_spots(spots: Iterable[OpeningSpot]) -> tuple[OpeningSpot, ...]:
    """Order legal initial settlements strongest first; ties break by Action label."""
    ordered = tuple(spots)
    if not ordered:
        raise ValueError("no opening settlements")
    return tuple(sorted(ordered, key=lambda spot: (-opening_spot_score(spot), spot.label)))


def choose_opening_settlement(options: Iterable[tuple[str, int]]) -> str:
    """The opening settlement with the most production pips.

    The installed model ranks opening nodes in an order that does not change
    with the board, so this choice does not consult Win Probability. An exact
    pip tie breaks on Action label, ascending, matching Analysis.
    """
    scored = tuple(options)
    if not scored:
        raise ValueError("no opening settlements")
    best = max(pips for _, pips in scored)
    return min(label for label, pips in scored if pips == best)
