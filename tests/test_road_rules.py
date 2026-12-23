from __future__ import annotations

import json
from itertools import pairwise
from pathlib import Path

import pytest
from catanatron.game import Game
from catanatron.models.enums import Action, ActionPrompt, ActionType
from catanatron.models.player import Color, RandomPlayer
from catanatron.serialization import state_from_json, state_to_json
from catanatron.state_functions import player_key

from catan_coach.domain.roads import holder, longest_trail
from catan_coach.engine.browser_play import player_view
from catan_coach.engine.road_rules import install_road_rules, restore_roads
from catan_coach.engine.web import create_local_app


def test_a_fork_is_not_a_single_trail_and_a_loop_can_revisit_a_vertex() -> None:
    fork = frozenset({(0, 1), (1, 2), (1, 3), (3, 4), (2, 5)})
    assert len(longest_trail(fork, frozenset())) == 4
    assert len(longest_trail(fork, frozenset({1}))) == 2
    loop = frozenset({(0, 1), (1, 2), (2, 3), (3, 4), (4, 5), (0, 5)})
    tail = loop | {(0, 6), (6, 7)}
    assert len(longest_trail(loop, frozenset())) == 6
    assert len(longest_trail(tail, frozenset())) == 8
    assert len(longest_trail(tail, frozenset({0}))) == 6
    assert len(longest_trail(loop, frozenset({0, 3}))) == 3
    assert len(longest_trail(frozenset({(0, 1), (1, 2), (2, 3)}), frozenset({0, 3}))) == 3


def test_road_tie_never_depends_on_dict_order() -> None:
    assert holder({"A": 4, "B": 3}, "A") is None
    assert holder({"A": 5, "B": 5}, "B") == "B"
    assert holder({"A": 5, "B": 5, "C": 4}, "C") is None
    assert holder({"A": 5, "B": 5}, None) is None
    assert holder({"A": 5, "B": 6}, "A") == "B"


RED, BLUE, ORANGE, WHITE = Color


@pytest.fixture
def game() -> Game:
    install_road_rules()
    return Game([RandomPlayer(c) for c in Color], seed=8)


def _place(
    game: Game, color: Color, kind: ActionType, value: object, *, initial: bool = False
) -> None:
    s = game.state
    s.is_initial_build_phase = initial
    s.current_player_index = s.current_turn_index = s.colors.index(color)
    s.current_prompt = ActionPrompt.PLAY_TURN
    key = player_key(s, color)
    s.player_state[f"{key}_HAS_ROLLED"] = True
    for name in ("WOOD", "BRICK", "WHEAT", "SHEEP"):
        s.player_state[f"{key}_{name}_IN_HAND"] = 2
    # Board placement validates connectivity even when skipping the UI prompt.
    game.execute(Action(color, kind, value), validate_action=False)


def _chain(game: Game, color: Color, nodes: list[int]) -> None:
    _place(game, color, ActionType.BUILD_SETTLEMENT, nodes[0], initial=True)
    for a, b in pairwise(nodes):
        _place(game, color, ActionType.BUILD_ROAD, (min(a, b), max(a, b)))


def _check(game: Game, color: Color, length: int, award: bool, points: int) -> None:
    s = game.state
    key = player_key(s, color)
    assert s.board.road_lengths[color] == length
    assert s.player_state[f"{key}_LONGEST_ROAD_LENGTH"] == length
    assert s.player_state[f"{key}_HAS_ROAD"] is award
    assert (s.board.road_color == color) is award
    assert s.player_state[f"{key}_VICTORY_POINTS"] == points
    assert s.player_state[f"{key}_ACTUAL_VICTORY_POINTS"] == points
    assert player_view(game, color.value)["longest_roads_by_player"][color.value] == length


@pytest.mark.engine
def test_opening_updates_the_first_road_in_local_and_room_views(tmp_path: Path) -> None:
    client = create_local_app(database_path=tmp_path / "test.sqlite", testing=True).test_client()
    host = client.post("/api/rooms", json={"name": "A", "capacity": 3}).get_json()
    url = "/api/rooms/" + host["code"]
    members = [host] + [
        client.post(url + "/join", json={"name": name}).get_json() for name in ("B", "C")
    ]
    headers = {m["viewer"]: {"Authorization": "Bearer " + m["token"]} for m in members}
    turn = client.post(url + "/start", headers=headers["RED"], json={"revision": 3}).get_json()[
        "state"
    ]
    first = turn["current_color"]
    for index in range(2):
        state = client.get(url, headers=headers[first]).get_json()["state"]
        move = state["current_playable_actions"][0]
        assert (
            client.post(
                url + "/actions",
                headers=headers[first],
                json={"state_index": index, "action": move},
            ).status_code
            == 200
        )
    for auth in headers.values():
        state = client.get(url, headers=auth).get_json()["state"]
        assert state["player_state"][f"P{state['colors'].index(first)}_LONGEST_ROAD_LENGTH"] == 1
        assert state["longest_roads_by_player"][first] == 1
    gid = client.post("/api/games", json={"players": ["HUMAN", "W", "R"]}).get_json()["game_id"]
    path = "/api/games/" + gid
    state = client.get(path + "/states/latest").get_json()
    for index in range(2):
        action = (
            state["current_playable_actions"][0]
            if state["current_color"] not in state["bot_colors"]
            else None
        )
        state = client.post(path + f"/actions?state_index={index}", json=action).get_json()
    assert state["player_state"]["P0_LONGEST_ROAD_LENGTH"] == 1
    assert (
        client.get(path + "/states/latest").get_json()["player_state"]["P0_LONGEST_ROAD_LENGTH"]
        == 1
    )


@pytest.mark.engine
def test_an_enemy_endpoint_counts_and_cannot_be_extended_through(game: Game) -> None:
    _place(game, BLUE, ActionType.BUILD_SETTLEMENT, 15, initial=True)
    _chain(game, RED, [0, 1, 2, 3, 4, 15])
    _check(game, RED, 5, True, 3)
    assert (15, 17) not in game.state.board.buildable_edges(RED)


@pytest.mark.engine
def test_road_building_card_awards_once_and_own_settlement_keeps_it(game: Game) -> None:
    _chain(game, RED, [0, 1, 2, 3, 4])
    _check(game, RED, 4, False, 1)
    game.state.is_road_building = True
    game.state.free_roads_available = 2
    _place(game, RED, ActionType.BUILD_ROAD, (4, 15))
    _check(game, RED, 5, True, 3)
    _place(game, RED, ActionType.BUILD_ROAD, (15, 17))
    _check(game, RED, 6, True, 3)
    _place(game, RED, ActionType.BUILD_SETTLEMENT, 2)
    _check(game, RED, 6, True, 4)


@pytest.mark.engine
@pytest.mark.parametrize("challengers", [0, 1, 2])
def test_interruption_revokes_transfers_or_sets_aside_the_award(
    game: Game, challengers: int
) -> None:
    _chain(game, RED, [0, 1, 2, 3, 4, 15, 17])
    _chain(game, BLUE, [8, 9, 2])
    if challengers:
        _chain(game, ORANGE, [23, 22, 20, 19, 21, 16])
    if challengers == 2:
        _chain(game, WHITE, [32, 11, 12, 13, 14, 37])
    _check(game, RED, 6, True, 3)
    _place(game, BLUE, ActionType.BUILD_SETTLEMENT, 2)
    _check(game, RED, 4, False, 1)
    assert all(2 not in component for component in game.state.board.connected_components[RED])
    _check(game, BLUE, 2, False, 2)
    if challengers == 1:
        _check(game, ORANGE, 5, True, 3)
    else:
        assert game.state.board.road_color is None
    if challengers == 2:
        _check(game, ORANGE, 5, False, 1)
        _check(game, WHITE, 5, False, 1)
        _place(game, ORANGE, ActionType.BUILD_ROAD, (5, 16))
        _check(game, ORANGE, 6, True, 3)


@pytest.mark.engine
def test_tied_incumbent_and_old_save_repair_preserve_hidden_points(game: Game) -> None:
    _chain(game, ORANGE, [23, 22, 20, 19, 21, 16])
    _chain(game, RED, [0, 1, 2, 3, 4, 15, 17, 18])
    _chain(game, BLUE, [8, 9, 2])
    _place(game, BLUE, ActionType.BUILD_SETTLEMENT, 2)
    _check(game, RED, 5, True, 3)
    _check(game, ORANGE, 5, False, 1)
    data = json.loads(json.dumps(state_to_json(game)))
    data["board"]["road_color"] = "ORANGE"
    red = player_key(game.state, RED)
    orange = player_key(game.state, ORANGE)
    hand = data["player_state"]
    hand[red + "_LONGEST_ROAD_LENGTH"] = 0
    hand[red + "_HAS_ROAD"] = False
    hand[orange + "_HAS_ROAD"] = True
    for suffix in ("_ACTUAL_VICTORY_POINTS", "_VICTORY_POINTS"):
        hand[red + suffix] -= 2
        hand[orange + suffix] += 2
    hand[red + "_ACTUAL_VICTORY_POINTS"] += 1
    restored = state_from_json(data, game.state.players)
    restore_roads(restored)
    restore_roads(restored)
    assert restored.state.player_state[red + "_VICTORY_POINTS"] == 3
    assert restored.state.player_state[red + "_ACTUAL_VICTORY_POINTS"] == 4
    assert restored.state.player_state[red + "_LONGEST_ROAD_LENGTH"] == 5
    _check(restored, ORANGE, 5, False, 1)
    assert restored.state.board.road_color == RED


@pytest.mark.engine
def test_cut_ring_still_counts_every_edge_and_can_grow(game: Game) -> None:
    _chain(game, RED, [0, 1, 2, 3, 4, 5, 0])
    _chain(game, BLUE, [8, 9, 2])
    _place(game, BLUE, ActionType.BUILD_SETTLEMENT, 2)
    _check(game, RED, 6, True, 3)
    assert len(game.state.board.connected_components[RED]) == 1
    _place(game, RED, ActionType.BUILD_ROAD, (0, 20))
    _check(game, RED, 6, True, 3)
