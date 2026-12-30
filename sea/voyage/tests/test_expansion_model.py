"""Runtime checks for the same four-seat forecasts as the Colab exports."""

from __future__ import annotations

from copy import deepcopy
from pathlib import Path

import numpy as np
import pytest

from voyage.atlas import SCENES, SIZES
from voyage.bots import choose
from voyage.engine import fresh, reduce_action
from voyage.forecast import odds
from voyage.voyage_model import current_model
from voyage.web import create_app


def test_coverage_matches_offline_weights(tmp_path: Path) -> None:
    app = create_app(tmp_path / "model.db", automatic=False)
    info = app.test_client().get("/api/info").get_json()
    assert info["model"]
    model = current_model()
    assert model is not None
    for scene in SCENES:
        for size in SIZES:
            cell = f"{scene}/{size}"
            if cell in model.settings["accepted"]:
                assert info["forecasts"][cell] == "V2"
            elif cell in ("SC_NSHO/medium", "SC_4ISL/medium"):
                assert info["forecasts"][cell] == "V1"
            else:
                assert cell not in info["forecasts"]
    app.extensions["tables"].shutdown()


@pytest.mark.parametrize("scene", SCENES)
@pytest.mark.parametrize("size", SIZES)
def test_estimates_are_for_this_chart_only(scene: str, size: str) -> None:
    b, g = fresh(scene, size=size, seed=51532)
    assert odds(b, g) is None
    for _ in range(30):
        if g["turn"]:
            break
        i = g["actor"]
        reduce_action(b, g, i, choose(b, g, i))
    assert g["phase"] == "roll"
    current = current_model()
    supports = current.supports(g)
    priv = deepcopy(g)
    # Opponents can learn counts but neither card identities nor the shuffle.
    priv["players"][3].update(hand=[1, 0, 1, 0, 0], cards=[1, 0, 0, 0, 0])
    alt = deepcopy(priv)
    alt["players"][3].update(hand=[0, 0, 0, 2, 0], cards=[0, 0, 0, 0, 1])
    alt["secret"] = 0
    alt["deck"].reverse()
    if not supports and not (size == "medium" and scene in ("SC_NSHO", "SC_4ISL")):
        assert odds(b, g) is None
        return
    for view in (None, 0, 1, 2, 3):
        p = odds(b, priv, view)
        assert p is not None and len(p) == 4
        assert np.isfinite(p).all() and min(p) > 0 and max(p) < 1 and sum(p) == pytest.approx(1)
        if view != 3:
            assert odds(b, alt, view) == p
        if supports:
            assert current.estimate(b, priv, view) == p
    if supports:
        rotated = deepcopy(priv)
        rotated["players"] = rotated["players"][-1:] + rotated["players"][:-1]

        def rotate(n: int) -> int:
            if not n:
                return 0
            return (1 + abs(n) % 4) * (1 if n > 0 else -1)

        for k in ("links", "houses"):
            rotated[k] = [rotate(v) for v in rotated[k]]
        for k in ("first", "active", "actor", "route", "army"):
            if rotated[k] is not None:
                rotated[k] = (rotated[k] + 1) % 4
        if scene == "SC_PIRI":
            forts = rotated["quest"]["forts"]
            rotated["quest"]["forts"] = forts[-1:] + forts[:-1]
        for before, after in ((None, None), (3, 0)):
            original = odds(b, priv, before)
            shifted = odds(b, rotated, after)
            assert original is not None and shifted is not None
            np.testing.assert_allclose(shifted, np.roll(original, 1), rtol=1e-9)
    priv["phase"] = "discard"
    assert odds(b, priv) is None
    priv["winner"] = 2
    assert odds(b, priv) == [0.0, 0.0, 1.0, 0.0]


def test_broken_model_does_not_prevent_play(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from voyage import voyage_model

    (tmp_path / "voyage.calibration.json").write_text("not JSON", encoding="utf-8")
    monkeypatch.setattr(voyage_model, "MODEL", tmp_path)
    current_model.cache_clear()
    try:
        assert current_model() is None
        b, g = fresh("SC_WOND", size="small", seed=40661)
        while g["turn"] < 2:
            seat = g["actor"]
            reduce_action(b, g, seat, choose(b, g, seat, "captain"))
        assert odds(b, g) is None
        assert g["seq"] > 16
    finally:
        current_model.cache_clear()
