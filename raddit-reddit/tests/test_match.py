"""제목 티커 매칭 — $GME, 단어 경계, 오탐 방지."""
import pytest

from reddit import _title_has_ticker


@pytest.mark.parametrize(
    "title",
    [
        "GME earnings tonight",
        "Why $GME is up",
        "Bought more GME.",
        "(GME) squeeze?",
        "GME/AMC basket",
    ],
)
def test_matches(title):
    assert _title_has_ticker(title, "GME")


@pytest.mark.parametrize(
    "title",
    [
        "GMENTS is not a ticker",
        "XGME is something else",
        "gme lowercase noise",
        "GME2 rumor",
        "",
    ],
)
def test_rejects(title):
    assert not _title_has_ticker(title, "GME")


def test_common_word_ticker_needs_uppercase():
    assert not _title_has_ticker("I love this stock so much", "SO")
    assert _title_has_ticker("SO dividend hike", "SO")
