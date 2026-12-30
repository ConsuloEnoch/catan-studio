"""Regression cases for rejoining, timing, remote discovery and the bot endgame."""

from __future__ import annotations

import base64
import gzip
import hashlib
import json
import random
import secrets
from pathlib import Path

import pytest

from voyage.bots import choose, next_bot
from voyage.engine import fresh, reduce_action
from voyage.tunnel import HOST_KEY, public_origin, relay_address
from voyage.web import create_app


def test_retry_reuses_joined_seat(tmp_path: Path) -> None:
    app = create_app(tmp_path / "join.db", automatic=False)
    c = app.test_client()
    host = c.post("/api/rooms", json={"name": "Home"}).get_json()
    url = "/api/rooms/" + host["code"]
    mine = secrets.token_urlsafe(32)
    send = dict(name="Guest", claim=mine)
    first = c.post(url + "/join", json=send).get_json()
    assert first["token"] == mine and first["me"] == 1
    again = c.post(url + "/join", json=send).get_json()
    assert again["revision"] == 1 and again["me"] == 1 and again["token"] == mine
    assert (
        c.post(
            url + "/join", json={"name": "Guest", "claim": secrets.token_urlsafe(32)}
        ).status_code
        == 422
    )
    assert c.post(url + "/join", json={"name": "Guest", "claim": "invalid"}).status_code == 400
    auth = {"Authorization": "Bearer " + host["token"]}
    state = c.post(
        url + "/command", headers=auth, json={"command": "start", "revision": 1}
    ).get_json()
    assert c.post(url + "/join", json=send).get_json()["me"] == 1
    change = {"match": state["match"], "revision": 1, "command": "auto", "enabled": True}
    assert c.post(url + "/command", headers=auth, json=change).get_json()["seats"][0]["auto"]
    change["match"] = "wrong"
    assert c.post(url + "/command", headers=auth, json=change).status_code == 409
    assert (
        c.post(
            url + "/command",
            headers=auth,
            json={
                "match": state["match"],
                "revision": 1,
                "command": "act",
                "action": {"kind": "roll"},
            },
        ).status_code
        == 409
    )
    assert c.get(url + "?since=3&chat_since=0", headers=auth).get_json().get("chat") is None


def test_gzip_chart_and_uncompressed_token(tmp_path: Path) -> None:
    c = create_app(tmp_path / "gzip.db", automatic=False).test_client()
    request = {"Accept-Encoding": "gzip"}
    raw = c.get("/api/charts/SC_NSHO")
    zipped = c.get("/api/charts/SC_NSHO", headers=request)
    assert zipped.headers["Content-Encoding"] == "gzip"
    assert len(zipped.data) < len(raw.data) / 2
    assert gzip.decompress(zipped.data) == raw.data
    response = c.post("/api/rooms", json={"name": "test", "mode": "solo"}, headers=request)
    assert "Content-Encoding" not in response.headers
    assert "Cache-Control" in response.headers and response.headers["Cache-Control"] == "no-store"


def test_relay_pinning_and_addresses() -> None:
    key = base64.b64decode(HOST_KEY.split()[2])
    expected = "pG6qrBxubYfWa1Zadu/V0NUgjEDiBds/7e2xzte/QNM"
    assert base64.b64encode(hashlib.sha256(key).digest()).decode().rstrip("=") == expected
    for valid in ("a5c3c37ee0423a.app.lhr.life", "abcd012345.lhr.life", "abcd12345.localhost.run"):
        assert relay_address(json.dumps({"data": {"address": valid}})) == "https://" + valid
    for invalid in (
        "admin.localhost.run",
        "foo.example",
        "abcd123456.lhr.life.bad",
        "/redirect",
        "",
    ):
        assert relay_address(json.dumps({"data": {"address": invalid}})) is None
    assert relay_address("Try https://admin.localhost.run") is None
    assert public_origin("https://table.example.test/") == "https://table.example.test"
    for invalid in (
        "http://a.test",
        "https://a.test/home",
        "https://a.test:66000",
        "https://u:p@host",
    ):
        with pytest.raises(RuntimeError):
            public_origin(invalid)


def test_bot_converts_multiple_missing_city_materials() -> None:
    b, g = fresh("SC_4ISL", seed=401)
    g.update(active=0, actor=0, phase="main", deck=[], turn=400, rolled=True, setup=[])
    for n in [i for i, v in enumerate(b["nodes"]) if v["island"]][:5]:
        g["houses"][n] = 1
    g["players"][0]["hand"] = [8, 0, 0, 2, 1]
    g["bank"] = [11, 19, 19, 17, 18]
    for _ in range(2):
        a = choose(b, g, 0)
        assert a["kind"] == "bank" and a["take"] == [0, 0, 0, 0, 1]
        reduce_action(b, g, 0, a)
    assert choose(b, g, 0)["kind"] == "city"


def test_previous_overlong_seed_resolves() -> None:
    seed = 812060
    b, g = fresh("SC_4ISL", seed=seed)
    levels = ["sailor", "sailor", "cadet", "sailor"]
    random.Random(47832 + seed).shuffle(levels)
    while g["winner"] is None and g["turn"] <= 450 and g["seq"] < 3200:
        i = next_bot(g, [True] * 4)
        assert i is not None
        reduce_action(b, g, i, choose(b, g, i, levels[i]))
    assert g["winner"] is not None
