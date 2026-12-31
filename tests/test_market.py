"""Deterministic parser tests. No historical dataset is bundled in this suite."""

from datetime import datetime

import pytest

from pipeline import market


def test_ashare_mapping_and_incomplete_bar():
    now = datetime.fromisoformat("2026-12-31T14:59:59+08:00")
    rows = [
        ["2026-12-30", "1531.88", "1568", "1575", "1529", "41655.000"],
        ["2026-12-31", "1567.90", "1568", "1576", "1555.88", "28825.000"],
    ]
    bars = market._bars("600519", rows, now)
    assert bars == [
        {
            "symbol": "600519",
            "opened_at": "2026-12-30T09:30:00+08:00",
            "closed_at": "2026-12-30T15:00:00+08:00",
            "open": 1531.88,
            "close": 1568,
            "high": 1575,
            "low": 1529,
            "volume": 4165500,
        }
    ]
    assert len(market._bars("600519", rows, now.replace(hour=16))) == 2


@pytest.mark.parametrize(
    "bad",
    [
        ["2026-12-30", "NaN", "1", "2", "1", "5"],
        ["2026-12-30", "1", "3", "2", "1", "5"],
        ["2026-12-30", "1", "2", "2", "1", "0"],
        ["2026-12-30", "1", "2", "2", "1", "0.001"],
        ["2026-12-27", "1", "2", "2", "1", "5"],
    ],
)
def test_reject_bad_rows(bad):
    now = datetime.fromisoformat("2026-12-31T18:00:00+08:00")
    with pytest.raises(ValueError):
        market._bars("000001", [bad], now)


def test_reject_ambiguous_order_and_naive_clock():
    first = ["2026-12-29", "1", "2", "2", "1", "5"]
    second = ["2026-12-30", "1", "2", "2", "1", "5"]
    now = datetime.fromisoformat("2026-12-31T18:00:00+08:00")
    for rows in ([first, first], [second, first]):
        with pytest.raises(ValueError):
            market._bars("000001", rows, now)
    with pytest.raises(ValueError):
        market._bars("000001", [first], now.replace(tzinfo=None))


def test_no_symbol_injection():
    with pytest.raises(ValueError):
        market.fetch("000001,day,,,100,qfq")


def test_us_regular_close_and_share_units():
    now = datetime.fromisoformat("2026-12-31T16:00:00Z")
    rows = [
        ["2026-12-30", "10", "12", "12", "10", "345"],
        ["2026-12-31", "10", "12", "12", "10", "561"],
    ]
    bars = market._bars("AAPL", rows, now)
    assert len(bars) == 1 and bars[0]["closed_at"] == "2026-12-30T16:00:00-05:00"
    assert bars[0]["volume"] == 345


def test_http_date_never_advances_local_clock():
    now = datetime.fromisoformat("2026-12-31T14:55:00+08:00")
    assert market._cutoff(now, "Thu, 31 Dec 2026 07:02:10 GMT") == now
    assert market._cutoff(now, "Thu, 31 Dec 2026 06:44:10 GMT") < now
