"""Fetch a small research watchlist. No synthetic fill-ins or persisted provider dump.

The caller is responsible for distribution permissions. Front-adjusted data are
current vendor snapshots that may change after a corporate action.
"""

from __future__ import annotations

import math
import time
from datetime import UTC, date, datetime, timedelta, timezone, tzinfo
from decimal import Decimal, InvalidOperation
from email.utils import parsedate_to_datetime
from typing import Any
from zoneinfo import ZoneInfo

import requests

WATCHLIST = {
    "600519": "贵州茅台",
    "000001": "平安银行",
    "600036": "招商银行",
    "300750": "宁德时代",
    "002594": "比亚迪",
    "601318": "中国平安",
    "600900": "长江电力",
    "000858": "五粮液",
}
US_WATCHLIST = {
    "AAPL": "苹果",
    "MSFT": "微软",
    "TSLA": "特斯拉",
    "NVDA": "英伟达",
    "AMZN": "亚马逊",
    "META": "Meta Platforms",
    "GOOGL": "谷歌-A",
    "AMD": "超威半导体",
}
CHINA = timezone(timedelta(hours=8), "Asia/Shanghai")
ENDPOINT = "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get"


def _zone(symbol: str) -> tzinfo:
    return CHINA if symbol in WATCHLIST else ZoneInfo("America/New_York")


def _cutoff(now: datetime, server_date: str | None) -> datetime:
    """A stale HTTP cache or a fast machine clock must not finalize a partial bar."""
    if now.utcoffset() is None:
        raise ValueError("An aware clock is required")
    if not server_date:
        return now
    server = parsedate_to_datetime(server_date)
    if server.utcoffset() is None:
        raise ValueError("Missing HTTP date offset")
    return min(now, server)


def _price(value: Any) -> float:
    if isinstance(value, bool):
        raise TypeError("Boolean price")
    price = float(value)
    if not math.isfinite(price) or price <= 0:
        raise ValueError("Invalid price")
    return price


def _bars(symbol: str, rows: list[list[Any]], as_of: datetime) -> list[dict[str, Any]]:
    if as_of.utcoffset() is None:
        raise ValueError("An aware clock is required")
    china = symbol in WATCHLIST
    zone = _zone(symbol)
    result: list[dict[str, Any]] = []
    previous = date.min
    for row in rows:
        # The provider reports open, CLOSE, high, low, then volume.
        stamp, opening, closing, maximum, minimum, lots = row[:6]
        day = date.fromisoformat(stamp)
        if day <= previous or day.weekday() >= 5:
            raise ValueError("Expected chronological, unique weekday sessions")
        previous = day
        opened = datetime(day.year, day.month, day.day, 9, 30, tzinfo=zone)
        # Conservatively defer US early closes until the full regular close.
        closed = opened.replace(hour=15 if china else 16, minute=0)
        if closed > as_of:
            continue
        o, c, h, low = map(_price, (opening, closing, maximum, minimum))
        if low > min(o, c) or h < max(o, c):
            raise ValueError("Bad OHLC envelope")
        try:
            # Mainland equity volume is reported in lots of 100 shares.
            volume = Decimal(str(lots)) * (100 if china else 1)
        except InvalidOperation as exc:
            raise ValueError("Bad volume") from exc
        if (
            not volume.is_finite()
            or not 0 < volume < 2**63
            or volume != volume.to_integral_value()
        ):
            raise ValueError("Expected positive whole-share volume")
        result.append(
            {
                "symbol": symbol,
                "opened_at": opened.isoformat(),
                "closed_at": closed.isoformat(),
                "open": o,
                "high": h,
                "low": low,
                "close": c,
                "volume": int(volume),
            }
        )
    return result


def _decode(
    symbol: str, code: str, data: dict[str, Any], as_of: datetime, url: str
) -> dict[str, Any]:
    china = symbol in WATCHLIST
    if data["code"] != 0:
        raise ValueError("Market source returned an error")
    series = data["data"][code]
    qt = series["qt"][code]
    if qt[2] != code[2:]:
        raise ValueError("Wrong quote symbol")
    stamp = datetime.strptime(qt[30], "%Y%m%d%H%M%S" if china else "%Y-%m-%d %H:%M:%S")
    stamp = stamp.replace(tzinfo=_zone(symbol))
    if stamp > as_of + timedelta(minutes=2):
        raise ValueError("Quote timestamp is in the future")
    # The quote can be intraday. It is separate from the daily backtest inputs.
    rows = series["qfqday" if china else "day"]
    bars = _bars(symbol, rows, min(as_of, stamp))
    if len(bars) < 400:
        raise ValueError("Incomplete daily history")
    if as_of - datetime.fromisoformat(bars[-1]["closed_at"]) > timedelta(days=14):
        raise ValueError("Stale daily history")
    return {
        "symbol": symbol,
        "name": (WATCHLIST if china else US_WATCHLIST)[symbol],
        "currency": "CNY" if china else "USD",
        "bars": bars,
        "provider": "腾讯证券",
        "source_url": url,
        "adjustment": "前复权" if china else "未复权",
        "quote": {"price": _price(qt[3]), "asof": stamp.isoformat()},
    }


def fetch(symbol: str) -> dict[str, Any]:
    """Return a vendor snapshot. Raise on missing/invalid data instead of fabricating rows."""
    if symbol in WATCHLIST:
        code = ("sh" if symbol.startswith("6") else "sz") + symbol
    elif symbol in US_WATCHLIST:
        code = f"us{symbol}.OQ"
    else:
        raise ValueError("Ticker is outside the watchlist")
    adjustment = "qfq" if symbol in WATCHLIST else ""
    url = f"{ENDPOINT}?param={code},day,,,520,{adjustment}"
    for attempt in range(3):
        try:
            response = requests.get(url, timeout=(5, 12), allow_redirects=False)
            if response.status_code != 200:
                raise ValueError(f"Market source returned HTTP {response.status_code}")
            now = datetime.now(UTC)
            as_of = _cutoff(now, response.headers.get("Date"))
            if now - as_of > timedelta(days=1):
                raise ValueError("Market data response is older than 24 hours")
            return _decode(symbol, code, response.json(), as_of, url)
        except (
            requests.RequestException,
            ValueError,
            KeyError,
            IndexError,
            TypeError,
        ) as exc:
            if attempt == 2:
                raise RuntimeError(
                    f"{symbol} quote unavailable ({type(exc).__name__}: {exc})"
                ) from exc
            time.sleep(0.5 * 2**attempt)
    raise RuntimeError("All data requests failed")
