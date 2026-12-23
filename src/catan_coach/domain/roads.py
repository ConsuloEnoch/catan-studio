"""Longest edge-simple trail and the incumbent rule for the road award."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Hashable, Mapping
from functools import lru_cache
from typing import TypeVar

Edge = tuple[int, int]
Seat = TypeVar("Seat", bound=Hashable)
MINIMUM = 5


def holder(lengths: Mapping[Seat, int], previous: Seat | None) -> Seat | None:
    longest = max(lengths.values(), default=0)
    if longest < MINIMUM:
        return None
    if previous is not None and lengths.get(previous) == longest:
        return previous
    leaders = [seat for seat, length in lengths.items() if length == longest]
    return leaders[0] if len(leaders) == 1 else None


@lru_cache(maxsize=4096)
def longest_trail(roads: frozenset[Edge], blocked: frozenset[int]) -> tuple[Edge, ...]:
    """An enemy intersection may be an endpoint. Mark pieces, not vertices, as used."""
    links: dict[int, list[tuple[int, int, Edge]]] = defaultdict(list)
    for i, edge in enumerate(sorted(roads)):
        a, b = edge
        links[a].append((b, 1 << i, edge))
        links[b].append((a, 1 << i, edge))
    best: tuple[Edge, ...] = ()
    path: list[Edge] = []

    def walk(node: int, used: int) -> None:
        nonlocal best
        if len(path) > len(best):
            best = tuple(path)
        if used and node in blocked:
            return
        for other, bit, piece in links[node]:
            if not used & bit:
                path.append(piece)
                walk(other, used | bit)
                path.pop()

    for start in links:
        walk(start, 0)
        if len(best) == len(roads):
            break
    return best
