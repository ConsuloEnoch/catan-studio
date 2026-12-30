"""Produce isolated pre-merge examples in this build, without accessing a user's saves."""

import sys
from pathlib import Path

project = Path(__file__).resolve().parents[1]
classic = project.parent
sea = classic / "sea"
sys.path[:0] = [str(classic / "src"), str(sea)]
from catan_coach.engine.web import create_local_app, get_game_state
from voyage.bots import choose, next_bot
from voyage.rooms import Tables


def make(path):
    path.mkdir(parents=True, exist_ok=False)
    original = path / "games.sqlite"
    app = create_local_app(database_path=original, model_path=classic / "model.txt")
    c = app.test_client()
    for layout in ("BASE", "TOURNAMENT", "MINI"):
        p = ["HUMAN", "R", "F"] + ([] if layout == "MINI" else ["VP"])
        res = c.post("/api/games", json={"players": p, "map_template": layout})
        assert res.status_code == 200, res.get_data()[:116]
        identity = res.get_json()["game_id"]
        route = "/api/games/" + identity
        for n in range(12):
            v = c.get(route + "/states/latest").get_json()
            with app.app_context():
                g = get_game_state(identity)
                automatic = g.state.current_player().is_bot
            step = c.post(
                route + "/actions?state_index=" + str(n),
                json=None if automatic else v["current_playable_actions"][0],
            )
            assert step.status_code == 200, (step.status_code, step.data[:120])
    room = c.post("/api/rooms", json={"name": "老房主"}).get_json()
    key = "/api/rooms/" + room["code"]
    second = c.post(key + "/join", json={"name": "朋友"}).get_json()
    started = c.post(
        key + "/start",
        json={"revision": second["revision"]},
        headers={"Authorization": "Bearer " + room["token"]},
    )
    assert started.status_code == 200, (started.status_code, started.get_json().get("error"))
    for k in ("search_hub", "room_reviews", "deep_reviews"):
        app.extensions[k].close()
    t = Tables(path / "voyage.sqlite3", automatic=False)
    for scene in ["SC_FOG", "SC_CLVI", "SC_WOND"]:
        code, _token = t.create(
            dict(mode="solo", scene=scene, size="large", name="领航者", show=True, fast=True)
        )
        r = t.store.read(code)
        b = t.store.chart(r["match"])
        while r["game"]["winner"] is None and r["game"]["seq"] < 1750:
            g = r["game"]
            i = next_bot(g, [True] * 4)
            a = choose(b, g, i)
            t._play(r, i, a)
            if scene != "SC_WOND" and r["game"]["seq"] > 44 and r["game"]["actor"] == 0:
                break
    code, _token = t.create(
        dict(mode="friends", scene="SC_NEW", size="small", name="老船长", chart_key=10101)
    )
    t.join(code, "朋友")
    entry = t.store.read(code)
    t._start(entry)
    t.shutdown()
    print("Generated independent legacy fixtures", sorted(p.name for p in path.glob("*.sqlite*")))


if __name__ == "__main__":
    make(project / "build/qa" / sys.argv[1])
