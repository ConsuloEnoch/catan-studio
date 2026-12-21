import pytest

from catan_coach.domain.policy import (
    OpeningSpot,
    choose_opening_settlement,
    opening_spot_score,
    rank_opening_spots,
)


def test_opening_settlement_prefers_production_then_label() -> None:
    chosen = choose_opening_settlement(
        (
            ("BUILD_SETTLEMENT 16", 4),
            ("BUILD_SETTLEMENT 2", 9),
            ("BUILD_SETTLEMENT 10", 9),
        )
    )

    assert chosen == "BUILD_SETTLEMENT 10"


def test_opening_settlement_rejects_an_empty_list() -> None:
    with pytest.raises(ValueError, match="opening"):
        choose_opening_settlement(())


def test_opening_spot_score_rewards_pips_and_coverage_over_weak_port() -> None:
    weak_port = OpeningSpot("BUILD_SETTLEMENT 26", pips=4, distinct_resources=1, port="3:1")
    strong_interior = OpeningSpot("BUILD_SETTLEMENT 8", pips=11, distinct_resources=3)
    second_missing = OpeningSpot(
        "BUILD_SETTLEMENT 13", pips=10, distinct_resources=2, new_resources=2
    )
    matching_port = OpeningSpot(
        "BUILD_SETTLEMENT 49",
        pips=7,
        distinct_resources=1,
        new_resources=1,
        port="SHEEP",
        matching_port_pips=7,
    )

    assert opening_spot_score(strong_interior) > opening_spot_score(weak_port)
    assert opening_spot_score(second_missing) > opening_spot_score(weak_port)
    assert opening_spot_score(matching_port) > opening_spot_score(weak_port)
    assert rank_opening_spots((weak_port, strong_interior))[0] == strong_interior
