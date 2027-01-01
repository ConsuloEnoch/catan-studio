"""Shared decision clocks. Only the host chooses a deadline or advances a seat.

Absolute milliseconds survive a reconnect. The client receives the server's time
as well, so a phone with an incorrect wall clock still shows the right duration.
The surrounding move transaction owns both the deadline and its resulting move.
"""

from __future__ import annotations

import time
from typing import Any

LIMITS = (0, 30, 60, 90, 120)
Clock = dict[str, Any]


def now() -> int:
    return time.time_ns() // 1_000_000


def valid(seconds: object) -> bool:
    return type(seconds) is int and seconds in LIMITS


def arm(seconds: int, *, delay: int = 0) -> int:
    return now() + seconds * 1000 + delay if seconds and valid(seconds) else 0


def expired(deadline: int) -> bool:
    return 0 < deadline <= now()


def view(seconds: int, deadline: int, timeout: bool = False) -> Clock | None:
    if not seconds or not valid(seconds):
        return None
    return dict(seconds=seconds, until=deadline, now=now(), timed_out=timeout)
