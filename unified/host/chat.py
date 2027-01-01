"""The classic table's transient chat, now shared by both room protocols."""

from __future__ import annotations

import secrets
import threading
import time
import unicodedata
from collections import OrderedDict, deque
from typing import Any, TypedDict

from flask import abort

REACTIONS = {
    "nice",
    "wow",
    "thanks",
    "wait",
    "trade",
    "deal",
    "WOOD",
    "BRICK",
    "SHEEP",
    "WHEAT",
    "ORE",
}
REACTION_SECONDS = 4.5
_REACTION_COOLDOWN = 1.5
_CHAT_HISTORY = 80
_CHAT_ROOMS = 128


class ChatLine(TypedDict):
    id: int
    color: str
    name: str
    text: str


class TableChat:
    """Bounded, in-memory chat and quick reactions, independent of move revisions."""

    def __init__(self) -> None:
        self.condition = threading.Condition()
        self.sequence = 0
        self.slots = threading.BoundedSemaphore(6)
        self.reactions: dict[tuple[str, str], tuple[float, str, str]] = {}
        self.chats: OrderedDict[str, deque[ChatLine]] = OrderedDict()

    def post_chat(self, code: str, color: str, name: str, text: str) -> ChatLine:
        # Keep chat out of game documents, action logs and replay exports.
        with self.condition:
            lines = self.chats.setdefault(code, deque(maxlen=_CHAT_HISTORY))
            self.chats.move_to_end(code)
            if len(self.chats) > _CHAT_ROOMS:
                self.chats.popitem(last=False)
            # The millisecond timestamp also serves as a per-room cursor. Two
            # people hitting send at once must still have distinct IDs.
            now = int(time.time() * 1000)
            stamp = max(now, lines[-1]["id"] + 1) if lines else now
            if sum(m["color"] == color and m["id"] > stamp - 3000 for m in lines) >= 5:
                abort(429, "chat_cooldown")
            message = ChatLine(id=stamp, color=color, name=name, text=text)
            lines.append(message)
            self.notify()
            return message

    def chat_since(self, code: str, after: int | None) -> list[ChatLine]:
        if after is None:
            return []
        with self.condition:
            return [m for m in self.chats.get(code, ()) if m["id"] > after]

    def close_chat(self, code: str) -> None:
        with self.condition:
            self.chats.pop(code, None)
            self.reactions = {k: v for k, v in self.reactions.items() if k[0] != code}

    def react(self, code: str, viewer: str, kind: str) -> str:
        # Only the newest bubble per seat is live. Never touch the game's revision.
        with self.condition:
            now = time.monotonic()
            self.reactions = {
                key: entry
                for key, entry in self.reactions.items()
                if now - entry[0] < REACTION_SECONDS
            }
            previous = self.reactions.get((code, viewer))
            if previous and now - previous[0] < _REACTION_COOLDOWN:
                abort(429, "reaction_cooldown")
            key = secrets.token_hex(8)
            self.reactions[code, viewer] = (now, key, kind)
            self.notify()
            return key

    def bubbles(self, code: str) -> list[dict[str, Any]]:
        with self.condition:
            now = time.monotonic()
            return [
                {"id": key, "color": seat, "kind": kind, "ms": int(remaining * 1000)}
                for (room, seat), (sent, key, kind) in self.reactions.items()
                if room == code and (remaining := sent + REACTION_SECONDS - now) > 0
            ]

    def notify(self) -> None:
        with self.condition:
            self.sequence += 1
            self.condition.notify_all()


def chat_text(text: object) -> str:
    if not isinstance(text, str):
        abort(400, "invalid_chat")
    text = text.replace("\r\n", "\n").strip()
    # Permit ordinary Unicode and emoji sequences, but not control characters
    # or directional overrides that could disguise the sender.
    if (
        not 1 <= len(text) <= 240
        or not text.strip("\u200d \n")
        or any(unicodedata.category(c) in ("Cc", "Cf", "Cs") and c not in "\n\u200d" for c in text)
    ):
        abort(400, "invalid_chat")
    return text
