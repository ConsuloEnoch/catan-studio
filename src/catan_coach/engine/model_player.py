"""A Seat that plays the Action with the highest Win Probability.

An initial settlement is the exception: production pips choose it. The
installed model's opening ranking does not depend on the board.
"""

from __future__ import annotations

import random
from collections.abc import Callable
from dataclasses import dataclass, field

from catanatron.game import Game
from catanatron.models.enums import Action, ActionPrompt, ActionType
from catanatron.models.player import Color, Player

from catan_coach.domain.policy import choose_opening_settlement
from catan_coach.domain.prediction import FeatureMatrix, Probabilities, WinProbabilityModel
from catan_coach.domain.review import NEAR_TIE_LOSS, choose_near_tie
from catan_coach.domain.search import Budget
from catan_coach.engine.behavior import opening_pips
from catan_coach.engine.coach_policy import choose_coach_opening_settlement, select_coach_action
from catan_coach.engine.position import action_label
from catan_coach.engine.scoring import rank_resolved, reply_helps
from catan_coach.engine.search import RootPolicy, refine_position
from catan_coach.engine.trades import listed_actions

# Corpus games look this far ahead. A count, not a clock, so a seed replays.
CORPUS_SEARCH_SIMULATIONS = 4
CORPUS_SEARCH_DEPTH = 16

PreferenceAdjuster = Callable[[Game, Action], float]
OpeningChooser = Callable[[Game, list[Action]], Action]
DecisionSelector = Callable[[Game, list[Action], dict[str, float]], Action]


class _PredictOnlyModel:
    """Wrap a model without explain() so bot decisions skip unused TreeSHAP work."""

    def __init__(self, inner: WinProbabilityModel) -> None:
        self._inner = inner
        self.name = inner.name

    def predict(self, features: FeatureMatrix) -> Probabilities:
        return self._inner.predict(features)


@dataclass
class DecisionTrace:
    initial: dict[str, float] = field(default_factory=dict)
    values: dict[str, float] = field(default_factory=dict)
    visits: dict[str, int] = field(default_factory=dict)
    winning: dict[str, tuple[str, ...]] = field(default_factory=dict)
    selection_probability: float = 1.0


def _rank_for_play(
    game: Game, model: WinProbabilityModel, trace: DecisionTrace
) -> dict[str, float]:
    target: WinProbabilityModel = _PredictOnlyModel(model) if hasattr(model, "explain") else model
    ranked = rank_resolved(game, target)
    trace.winning = {r.action.label: r.winning_line for r in ranked.ranked if r.winning_line}
    trace.initial = {row.action.label: row.win_probability for row in ranked.ranked}
    return trace.initial


class WinProbabilityPlayer(Player):  # type: ignore[misc]
    """Chooses by the model. Exact ties break on Action label, matching Analysis.

    Initial settlements are chosen by production pips. Corpus games set
    `explore` so a near-tie is sampled from the game's own random stream.
    `search_simulations` looks ahead that many simulations, including on a
    trade reply. A single legal Action is never searched.
    """

    def __init__(
        self,
        color: Color,
        model: WinProbabilityModel,
        *,
        explore: bool = False,
        search_simulations: int = 0,
        policy_width: int = 3,
        preferences: PreferenceAdjuster | None = None,
        opening_chooser: OpeningChooser | None = None,
        decision_selector: DecisionSelector | None = None,
        policy: RootPolicy | None = None,
    ) -> None:
        if preferences is not None and search_simulations > 0:
            raise ValueError("preferences require zero search simulations")
        super().__init__(color)
        self._model = model
        self._explore = explore
        self._search_simulations = search_simulations
        self._policy_width = policy_width
        self._preferences = preferences
        self._opening_chooser = opening_chooser
        self._decision_selector = decision_selector
        self._policy = policy
        self.trace = DecisionTrace()

    def decide(self, game: Game, playable_actions: list[Action]) -> Action:
        self.trace = DecisionTrace()
        actions = _choices(game, playable_actions)
        if len(actions) == 1:
            return actions[0]
        if self._opening_chooser is not None and _is_opening_settlement(game, actions):
            return self._opening_chooser(game, actions)
        opening = _opening_settlement(game, actions)
        if opening is not None:
            return opening
        if self._search_simulations > 0:
            probabilities = _search_probabilities(
                game,
                self._model,
                self._search_simulations,
                policy_width=self._policy_width,
                policy=self._policy,
                trace=self.trace,
            )
        elif (
            game.state.current_prompt == ActionPrompt.DECIDE_TRADE
            and self._decision_selector is None
        ):
            return _reply(game, playable_actions, reply_helps(game, self._model))
        else:
            probabilities = _rank_for_play(game, self._model, self.trace)
        self.trace.values = probabilities
        if self.trace.winning:
            # A proven win always takes precedence, including during exploration.
            label = min(self.trace.winning, key=lambda s: (len(self.trace.winning[s]), s))
            return next(a for a in actions if action_label(a) == label)
        if self._decision_selector is not None:
            return self._decision_selector(game, actions, probabilities)
        if self._explore:
            high = max(probabilities.values())
            self.trace.selection_probability = 1.0 / sum(
                high - v <= NEAR_TIE_LOSS for v in probabilities.values()
            )
        return _choose(
            actions, probabilities, game, explore=self._explore, adjust=self._preferences
        )


def studio_player(
    color: Color,
    model: WinProbabilityModel,
    simulations: int = 0,
    *,
    explore: bool = False,
    policy: RootPolicy | None = None,
) -> WinProbabilityPlayer:
    """Shared by the Studio registry, data collection and frozen challenges."""
    return WinProbabilityPlayer(
        color,
        model,
        explore=explore,
        search_simulations=simulations,
        policy_width=4,
        opening_chooser=choose_coach_opening_settlement,
        decision_selector=None if explore else select_coach_action,
        policy=policy,
    )


def _is_opening_settlement(game: Game, actions: list[Action]) -> bool:
    return bool(
        game.state.is_initial_build_phase
        and actions
        and all(action.action_type == ActionType.BUILD_SETTLEMENT for action in actions)
    )


def _opening_settlement(game: Game, actions: list[Action]) -> Action | None:
    if not _is_opening_settlement(game, actions):
        return None
    label = choose_opening_settlement(
        (action_label(action), opening_pips(game, int(action.value))) for action in actions
    )
    for action in actions:
        if action_label(action) == label:
            return action
    raise ValueError(f"opening settlement {label} is not playable")


def _choices(game: Game, playable_actions: list[Action]) -> list[Action]:
    if game.state.current_prompt == ActionPrompt.DECIDE_TRADE:
        return list(playable_actions)
    return listed_actions(game)


def _search_probabilities(
    game: Game,
    model: WinProbabilityModel,
    simulations: int,
    *,
    policy_width: int = 3,
    policy: RootPolicy | None = None,
    trace: DecisionTrace | None = None,
) -> dict[str, float]:
    # Derived from the game seed and the ply, so the game's own stream stays
    # free for dice and for the near-tie sample. The same seed replays.
    child = random.Random(int(game.seed) * 1_000_003 + len(game.state.action_records))
    snapshots = list(
        refine_position(
            game,
            model,
            budget=Budget("simulations", simulations=simulations),
            clock=lambda: 0.0,
            rng=child,
            stop=lambda: False,
            batch_size=1,
            max_depth=CORPUS_SEARCH_DEPTH,
            policy_width=policy_width,
            policy=policy,
        )
    )
    if trace is not None:
        trace.initial = {row.action: row.win_probability for row in snapshots[0].lines}
        trace.visits = {row.action: row.visits for row in snapshots[-1].lines}
        trace.winning = {
            row.action: row.winning_line for row in snapshots[-1].lines if row.winning_line
        }
    return {line.action: line.win_probability for line in snapshots[-1].lines}


def _choose(
    actions: list[Action],
    probabilities: dict[str, float],
    game: Game,
    *,
    explore: bool,
    adjust: PreferenceAdjuster | None = None,
) -> Action:
    ranked: list[tuple[str, float]] = []
    for action in actions:
        label = action_label(action)
        if label not in probabilities:
            continue
        utility = probabilities[label]
        if adjust is not None:
            utility += adjust(game, action)
        ranked.append((label, utility))
    if not ranked:
        raise ValueError("no scored Action is legal")
    label = choose_near_tie(
        ranked,
        explore=explore,
        pick=game.state.random.randrange,
    )
    for action in actions:
        if action_label(action) == label:
            return action
    raise ValueError(f"best Action {label} is not playable")


def _reply(game: Game, playable_actions: list[Action], accept: bool) -> Action:
    chosen_type = ActionType.ACCEPT_TRADE if accept else ActionType.REJECT_TRADE
    for action in playable_actions:
        if action.action_type == chosen_type:
            return action
    for action in playable_actions:
        if action.action_type == ActionType.REJECT_TRADE:
            return action
    raise ValueError("no reply to the pending trade")
