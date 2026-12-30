"""Scenario-specific contracts, with and without a browser seat."""

from __future__ import annotations

import json
from copy import deepcopy
from pathlib import Path

import numpy as np
import pytest

from voyage.atlas import SCENES, SIZES
from voyage.board import closed_ships, ends, free_site, movable, points, rates
from voyage.bots import choose, next_bot
from voyage.engine import RuleError, fresh, legal, reduce_action
from voyage.quests import PROJECTS, patrol, textiles, touched, visible, winner
from voyage.rooms import Tables, game_view
from voyage.voyage_model import masked, matrix, sample
from voyage.web import create_app

from .test_game import Dice, give


def active(scene: str, scale: str = "medium", seed: int = 13) -> tuple[dict, dict]:
    b, g = fresh(scene, size=scale, seed=seed)
    g.update(phase="main", turn=9, active=0, actor=0, rolled=True, setup=[])
    return b, g


@pytest.mark.parametrize("scene", SCENES)
def test_size_increases_real_area_not_zoom(scene: str) -> None:
    for seed in (42, 87, 148):
        land = []
        for k, size in enumerate(SIZES):
            b, g = fresh(scene, size=size, seed=seed)
            assert b["size"] == g["size"] == size and len(b["ports"]) == 7 + k * 2
            land.append(sum(1 for t in b["tiles"] if t["island"] or t["kind"] == "fog"))
            for e in b["edges"]:
                assert sum(b["tiles"][t]["number"] in (6, 8) for t in e["tiles"]) <= 1
            assert g["target"] == SCENES[scene]
        assert land == sorted(set(land))


def test_fog_projection_and_memory() -> None:
    b, g = active("SC_FOG")
    assert g["hidden"] and not g["quest"]["revealed"]
    public = json.dumps([b, game_view(b, g, 0, None)])
    assert "hidden" not in public and "secret" not in public
    unknown = next(int(k) for k, t in g["hidden"].items() if t[2])
    assert b["tiles"][unknown]["kind"] == "fog"
    assert not b["tiles"][unknown]["number"]
    other = deepcopy(g)
    other["hidden"][str(unknown)] = ["sea", 0, 0]
    assert sample(b, g) == sample(b, other)
    assert choose(b, g, 0) == choose(b, other, 0)
    old = deepcopy(g)
    g["phase"] = "raid"
    for kind in ("pirate", "robber"):
        with pytest.raises(RuleError):
            reduce_action(b, g, 0, {"kind": kind, "at": unknown})
    g["phase"] = "main"
    t = b["tiles"][unknown]
    edge = t["edges"][0]
    entry: dict = {}
    touched(b, g, 0, edge, entry)
    assert entry["explored"] and str(unknown) not in g["hidden"]
    after = visible(b, g)
    assert after["tiles"][unknown]["number"] > 0
    assert visible(b, old)["tiles"][unknown]["kind"] == "fog"
    assert all(after["nodes"][n]["island"] == 3 for n in t["nodes"])
    before = deepcopy(g)
    touched(b, g, 0, edge, {})
    assert before == g


def test_crossing_desert_awarded_once() -> None:
    b, g = active("SC_TTD")
    g["players"][0]["land"] = [1]
    give(g, 0, [2, 2, 2, 2, 0])
    for score in (3, 4):
        n = next(i for i, v in enumerate(b["nodes"]) if v.get("oasis") and free_site(b, g, i))
        g["links"][b["nodes"][n]["edges"][0]] = 1
        reduce_action(b, g, 0, dict(kind="town", at=n))
        assert points(g, 0) == score
    assert g["players"][0]["bonus"] == 2


def dock(b: dict, g: dict, n: int, seat: int = 0) -> int:
    e = next(
        e for e in b["nodes"][n]["edges"] if b["edges"][e]["sea"] and not b["edges"][e]["land"]
    )
    a, z = ends(b["edges"][e])
    g["houses"][a if n == z else z] = seat + 1
    g["pirate"] = -1
    give(g, seat, [1, 0, 1, 0, 0])
    reduce_action(b, g, seat, dict(kind="ship", at=e))
    return e


def test_first_contact_port_card_and_deliveries() -> None:
    b, g = active("SC_FTRI")
    charter = next(x for x in g["quest"]["gifts"] if x["kind"] == "port")
    e = dock(b, g, charter["n"])
    p = g["players"][0]
    assert charter["owner"] == 0 and p["permits"] == 1
    touched(b, g, 1, e, {})
    assert not g["players"][1]["permits"]
    reduce_action(b, g, 0, dict(kind="license", at=3))
    assert rates(b, g, 0)[3] == 2 and not p["permits"]
    give(g, 0, [2, 0, 2, 2, 0])
    reduce_action(b, g, 0, dict(kind="deliver"))
    assert p["bonus"] == 1 and p["deliveries"] == 1
    assert "deliver" not in legal(b, g, 0)
    prize = next(x for x in g["quest"]["gifts"] if x["kind"] == "card")
    dock(b, g, prize["n"])
    assert "draw" in g["private"][0] and sum(p["new"]) == 1
    assert "draw" not in json.dumps(game_view(b, g, 1, None))


def test_cloth_production_pirate_and_early_finish() -> None:
    b, g = active("SC_CLVI")
    g["phase"] = "raid"
    assert "pirate" not in legal(b, g, 0)
    g["phase"] = "main"
    villages = g["quest"]["villages"]
    v = villages[0]
    edge = dock(b, g, v["n"])
    p = g["players"][0]
    assert v["partners"] == [0] and p["cloth"] == 1
    assert edge in closed_ships(b, g, 0) and edge not in movable(b, g, 0)
    textiles(g, v["number"], {})
    assert p["cloth"] == 2 and points(g, 0) == 2
    give(g, 0, [0, 0, 2, 2, 0])
    reduce_action(b, g, 0, dict(kind="weave", at=0))
    assert p["cloth"] == 3 and "weave" not in legal(b, g, 0)
    g.update(phase="raid", after="main", pirate=-1)
    ship = next(k for k, x in enumerate(b["edges"]) if x["sea"] and not g["links"][k])
    t = next(t for t in b["edges"][ship]["tiles"] if b["tiles"][t]["kind"] == "sea")
    g["links"][ship] = -2
    g["players"][1]["cloth"] = 2
    reduce_action(b, g, 0, dict(kind="pirate", target=1, at=t, cloth=True))
    assert p["cloth"] == 4 and g["players"][1]["cloth"] == 1
    for village in villages[: len(villages) // 2 + 1]:
        village["left"] = 0
    assert winner(g) == 0


def test_pirate_fort_requires_capture_and_score() -> None:
    b, g = active("SC_PIRI")
    g["links"][0] = -1
    p = g["players"][0]
    p["special"] = 10
    assert winner(g) is None
    give(g, 0, [0, 0, 1, 0, 1])
    reduce_action(b, g, 0, dict(kind="arm"))
    assert p["arms"] == 1 and "arm" not in legal(b, g, 0)
    old = g["pirate"]
    g["dice"] = [5, 1]
    patrol(b, g, {}, Dice(1))
    assert g["pirate"] != old
    p["fort"] = 1
    reduce_action(b, g, 0, dict(kind="attack"), entropy=Dice(1))
    assert g["winner"] == 0 and p["fort"] == 0 and p["bonus"] == 2


def test_exclusive_wonders_and_race() -> None:
    b, g = active("SC_WOND")
    g["houses"][0] = -1
    g["houses"][1] = -2
    project = 1
    reduce_action(b, g, 0, dict(kind="commission", at=project))
    assert g["quest"]["claims"][1] == 0 and g["players"][0]["project"] == 1
    g.update(active=1, actor=1)
    with pytest.raises(RuleError):
        reduce_action(b, g, 1, dict(kind="commission", at=project))
    g.update(active=0, actor=0)
    p = g["players"][0]
    p["special"] = 8
    assert winner(g) is None
    give(g, 0, [n * 2 for n in PROJECTS[project][2]])
    reduce_action(b, g, 0, dict(kind="construct"))
    assert g["winner"] == 0
    p["special"] = 0
    p["stage"] = 4
    assert winner(g) == 0


def test_free_chart_separates_geography_from_secret_rng() -> None:
    b, g = fresh("SC_NEW", size="large", seed=1, chart_key=6666)
    same, other = fresh("SC_NEW", size="large", seed=2, chart_key=6666)
    assert b == same and g["secret"] != other["secret"] and g["deck"] != other["deck"]
    assert fresh("SC_NEW", size="large", seed=1, chart_key=6667)[0] != b
    assert fresh("SC_NEW", size="small", seed=1, chart_key=6666)[0] != b
    for wrong in (-1, True, "3", 1000000000):
        with pytest.raises(RuleError):
            fresh("SC_NEW", chart_key=wrong)  # type: ignore[arg-type]


def test_known_cloth_stalemate_does_not_need_timeout() -> None:
    # A blocked island once produced an endless stream of rolls and discards.
    b, g = fresh("SC_CLVI", seed=248310086, size="small")
    for _ in range(1800):
        if g["winner"] is not None:
            break
        i = next_bot(g, [True] * 4)
        assert i is not None
        action = choose(b, g, i, ["cadet", "sailor"][i % 2])
        reduce_action(b, g, i, action)
    assert g["winner"] is not None and g["turn"] < 450
    assert "final_round" not in g["last"]


def test_last_round_breaks_an_exhausted_table_fairly() -> None:
    b, g = active("SC_CLVI")
    g.update(turn=480, first=1)
    g["players"][1].update(bonus=8, cloth=1)
    g["players"][2].update(bonus=6, cloth=4)
    e = reduce_action(b, g, 0, dict(kind="end"))
    assert e["final_round"] == 120 and g["winner"] == 2
    assert not legal(b, g, 0)


@pytest.mark.parametrize("scene", SCENES)
def test_private_features_and_viewer_mask(scene: str) -> None:
    b, g = active(scene, scale="large", seed=991)
    for j, p in enumerate(g["players"]):
        p.update(hand=[2, 0, 1, j, 0], cards=[0, 0, 1, 1, 0])
    if scene == "SC_WOND":
        g["players"][1]["project"] = 2

    def features(
        observer: int | None = None, full: bool = False
    ) -> tuple[np.ndarray, tuple[str, ...]]:
        m, x = sample(b, g, observer, training=full)
        return matrix(np.asarray([m]), np.asarray([x]))

    public, names = features()
    all_rows, _ = features(full=True)
    assert all_rows.shape == (1, 4, len(names)) and np.isfinite(all_rows).all()
    assert len(names) == len(set(names))
    assert np.array_equal(masked(all_rows, names), public)
    for viewer in range(4):
        obs, _ = features(viewer)
        expected = public.copy()
        expected[:, viewer] = all_rows[:, viewer]
        assert np.array_equal(obs, expected)
    g["players"][1].update(hand=[1, 1, 0, 1, 1], cards=[1, 0, 0, 0, 1])
    assert np.array_equal(features()[0], public)
    assert not np.array_equal(features(1)[0][:, 1], all_rows[:, 1])


def finish(tables: Tables, code: str) -> None:
    # Most of this run only needs the actual reducer. The room/SQLite tests
    # cover every write. Persist one real end frame here for replay access.
    room = tables.store.read(code)
    g = room["game"]
    b = tables.store.chart(room["match"])
    while g["winner"] is None and g["seq"] < 3200:
        seat = next_bot(g, [True] * 4)
        assert seat is not None
        reduce_action(b, g, seat, choose(b, g, seat))
    assert g["winner"] is not None
    room["odds"] = [float(j == g["winner"]) for j in range(4)]
    tables.store.save(room, frame=True)


@pytest.mark.parametrize("scene", SCENES)
@pytest.mark.parametrize("size", SIZES)
def test_every_chart_supports_friends_and_bots(tmp_path: Path, scene: str, size: str) -> None:
    db = tmp_path / "room.sqlite"
    app = create_app(db, automatic=False)
    c = app.test_client()
    k = 0 if scene == "SC_NEW" else None
    args = {"size": size, "scene": scene, "chart_key": k}
    brief = c.get(
        "/api/charts/" + scene,
        query_string={"size": size, **({"chart_key": 0} if k is not None else {})},
    )
    preview = brief.get_json()
    assert brief.status_code == 200 and preview["size"] == size
    first = c.post("/api/rooms", json={"name": "甲", "show": True, "mode": "friends"}).get_json()
    path = "/api/rooms/" + first["code"]
    host = {"Authorization": "Bearer " + first["token"]}
    second = c.post(path + "/join", json={"name": "乙"}).get_json()
    guest = {"Authorization": "Bearer " + second["token"]}
    settings = dict(command="settings", revision=second["revision"], **args)
    assert c.post(path + "/command", headers=guest, json=settings).status_code == 403
    assert c.post(path + "/command", headers=host, json=settings).status_code == 200
    lobby = c.get(path, headers=guest).get_json()
    assert all(lobby[name] == value for name, value in args.items())
    s = c.post(
        path + "/command", headers=host, json=dict(command="start", revision=lobby["revision"])
    ).get_json()
    assert [seat["kind"] for seat in s["seats"]] == ["human", "human", "bot", "bot"]
    assert s["board"]["size"] == size and s["state"]["scene"] == scene
    assert s["state"]["chart_key"] == k and s["state"]["target"] == SCENES[scene]
    assert "hidden" not in json.dumps(s)
    if k is not None:
        assert s["board"]["tiles"] == preview["tiles"]
    settings.update(revision=s["revision"])
    assert c.post(path + "/command", headers=host, json=settings).status_code == 422
    for h in (host, guest):
        data = c.post(
            path + "/command",
            headers=h,
            json=dict(command="auto", enabled=True, revision=s["revision"]),
        )
        assert data.status_code == 200
        s = data.get_json()
    tables = app.extensions["tables"]
    for _ in range(17):
        tables.tick(s["code"])
    new_app = create_app(db, automatic=False)
    view = new_app.test_client().get(path, headers=guest).get_json()
    assert view["me"] == 1 and view["state"]["seq"] == 17
    assert view["board"] == s["board"] and view["size"] == size
    assert all(("hand" in row) == (j == 1) for j, row in enumerate(view["state"]["players"]))
    assert not view["state"]["legal"]
    replay = path + "/matches/" + s["match"]
    assert c.get(replay, headers=guest).status_code == 404
    recovered = c.post(
        path + "/command",
        headers=guest,
        json=dict(command="auto", enabled=False, revision=view["revision"]),
    )
    assert not recovered.get_json()["seats"][1]["auto"]
    finish(tables, s["code"])
    for auth in (guest, host):
        step = c.get(replay + "?seq=0", headers=auth).get_json()
        assert "hidden" not in json.dumps(step)
        assert step["state"]["size"] == size and step["state"]["scene"] == scene
        assert step["state"]["quest"] == s["state"]["quest"]
    ending = c.get(path, headers=guest).get_json()
    assert ending["history"][0]["size"] == size
    assert ending["history"][0]["chart_key"] == k
    reset = c.post(
        path + "/command", headers=host, json=dict(command="rematch", revision=ending["revision"])
    ).get_json()
    assert reset["state"] is None and reset["scene"] == scene and reset["size"] == size
    assert reset["chart_key"] == k
    tables.shutdown()
    new_app.extensions["tables"].shutdown()


def test_chart_key_and_scale_limits(tmp_path: Path) -> None:
    app = create_app(tmp_path / "options.sqlite", automatic=False)
    client = app.test_client()
    invalid: dict
    for invalid in (
        {"size": "huge"},
        {"size": None},
        {"size": True},
        {"size": []},
        {"scene": "SC_NEW", "chart_key": True},
        {"scene": "SC_NEW", "chart_key": 10**9},
        {"chart_key": 6},
        {"scene": "?"},
    ):
        result = client.post("/api/rooms", json={"name": "甲", **invalid})
        assert result.status_code == 422, (invalid, result.get_json())
    assert client.get("/api/charts/SC_TTD?chart_key=43").status_code == 400
    assert client.get("/api/charts/SC_NEW?chart_key=-1").status_code == 400
    assert client.get("/api/charts/SC_NEW?size=huge").status_code == 400


@pytest.mark.parametrize("scene", SCENES)
def test_solo_fork_keeps_chart_and_progress(tmp_path: Path, scene: str) -> None:
    app = create_app(tmp_path / "solo.sqlite", automatic=False)
    tables = app.extensions["tables"]
    code, token = tables.create(dict(name="甲", mode="solo", size="small", scene=scene, show=True))
    start = tables.store.read(code)
    state = start["game"]
    chart = tables.store.chart(start["match"])
    assert start["size"] == "small"
    assert all(s["kind"] == "bot" for s in start["seats"][1:])
    i = state["actor"]
    tables._play(start, i, choose(chart, state, i))
    finish(tables, code)
    code2, token2 = tables.fork(start, 0, start["match"], 1)
    assert token != token2 and code != code2
    branch = tables.store.read(code2)
    copy = branch["game"]
    assert copy["seq"] == 0 and copy["secret"] != state["secret"]
    assert copy["houses"] == state["houses"] and copy["quest"] == state["quest"]
    assert branch["size"] == "small" and branch["chart_key"] == start["chart_key"]
    assert tables.store.chart(branch["match"]) == chart
    assert copy.get("hidden") == state.get("hidden")
    tables.shutdown()
