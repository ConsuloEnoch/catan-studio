"""Register Catan Coach model-backed bots and cache loaded LightGBM models."""

from __future__ import annotations

import threading
from dataclasses import dataclass
from pathlib import Path
from typing import cast

from catanatron.game import Game
from catanatron.models.enums import Action
from catanatron.models.player import Color, Player
from catanatron.players.value import ValueFunctionPlayer
from catanatron.registry import REGISTRY

from catan_coach.domain.prediction import WinProbabilityModel
from catan_coach.engine.chance import sample_hidden_cards
from catan_coach.engine.features import feature_names, public_vp_indices, uses_standard_layout
from catan_coach.engine.model_player import WinProbabilityPlayer
from catan_coach.engine.position import _copy_without_sharing_rng
from catan_coach.engine.trades import listed_actions
from catan_coach.models.baselines import VictoryPointShareModel
from catan_coach.models.gbdt import GbdtModel, calibration_sidecar

_MODEL_LOCK = threading.Lock()
_Stamp = tuple[int, int, int, int]
_MODEL_CACHE: dict[tuple[int, Path], tuple[tuple[_Stamp, _Stamp | None], GbdtModel]] = {}
_DEFAULT_MODEL_PATH = Path(__file__).parents[3] / "model.txt"
_ACTIVE_MODEL_PATH: Path = _DEFAULT_MODEL_PATH


def set_active_model_path(model_path: Path) -> None:
    """Point registered Coach bots at the server's configured model path."""
    global _ACTIVE_MODEL_PATH
    _ACTIVE_MODEL_PATH = model_path


def _stamp(path: Path) -> _Stamp:
    stat = path.stat()
    return stat.st_mtime_ns, stat.st_ctime_ns, stat.st_size, stat.st_ino


def load_cached_model(
    num_players: int,
    model_path: Path,
) -> tuple[WinProbabilityModel, bool]:
    """Load and cache the trained GBDT model when compatible with ``num_players``."""
    names = feature_names(num_players)
    if model_path.is_file():
        sidecar = calibration_sidecar(model_path)
        stamp = (_stamp(model_path), _stamp(sidecar) if sidecar.is_file() else None)
        cache_key = (num_players, model_path.resolve())
        with _MODEL_LOCK:
            entry = _MODEL_CACHE.get(cache_key)
            if entry is None or entry[0] != stamp:
                cached = GbdtModel.load(model_path, name="production-features", feature_names=names)
                _MODEL_CACHE[cache_key] = (stamp, cached)
            else:
                cached = entry[1]
        if len(names) >= cached.width:
            return cached, False
    return VictoryPointShareModel(public_vp_indices(num_players)), True


def model_for_game(game: Game, model_path: Path) -> tuple[WinProbabilityModel, bool]:
    count = len(game.state.colors)
    if not uses_standard_layout(game):
        return VictoryPointShareModel(tuple(range(count))), True
    return load_cached_model(count, model_path)


def _heuristic_choice(game: Game, player: ValueFunctionPlayer) -> Action:
    clone = _copy_without_sharing_rng(game)
    sample_hidden_cards(clone, clone.random)
    return cast(Action, player.decide(clone, listed_actions(clone)))


class CoachModelPlayer(Player):  # type: ignore[misc]
    """Master AI powered by the calibrated LightGBM win-probability model."""

    LABEL = "Coach Model"
    IS_BOT = True

    @dataclass(frozen=True)
    class Params:
        explore: bool = False

    def __init__(self, color: Color, params: Params | None = None) -> None:
        super().__init__(color, params)
        self._model_path = _ACTIVE_MODEL_PATH
        self._fallback_bot = ValueFunctionPlayer(color)

    def decide(self, game: Game, playable_actions: list[Action]) -> Action:
        model, fallback = model_for_game(game, self._model_path)
        if fallback:
            return _heuristic_choice(game, self._fallback_bot)
        delegate = WinProbabilityPlayer(
            self.color,
            model,
            explore=bool(self.params.explore),
            search_simulations=0,
        )
        return delegate.decide(game, playable_actions)


class CoachSearchPlayer(Player):  # type: ignore[misc]
    """Grandmaster AI combining the calibrated LightGBM model with lookahead search."""

    LABEL = "Coach Search"
    IS_BOT = True

    @dataclass(frozen=True)
    class Params:
        simulations: int = 8
        explore: bool = False

    def __init__(self, color: Color, params: Params | None = None) -> None:
        super().__init__(color, params)
        self._model_path = _ACTIVE_MODEL_PATH
        self._fallback_bot = ValueFunctionPlayer(color)

    def decide(self, game: Game, playable_actions: list[Action]) -> Action:
        model, fallback = model_for_game(game, self._model_path)
        if fallback:
            return _heuristic_choice(game, self._fallback_bot)
        simulations = max(0, min(64, int(self.params.simulations)))
        delegate = WinProbabilityPlayer(
            self.color,
            model,
            explore=bool(self.params.explore),
            search_simulations=simulations,
        )
        return delegate.decide(game, playable_actions)


def register_coach_bots(model_path: Path = _DEFAULT_MODEL_PATH) -> None:
    """Ensure ``COACH_MODEL`` and ``COACH_SEARCH`` are registered for web play."""
    set_active_model_path(model_path)
    REGISTRY.register("COACH_MODEL", CoachModelPlayer, replace=True)
    REGISTRY.register("COACH_SEARCH", CoachSearchPlayer, replace=True)
