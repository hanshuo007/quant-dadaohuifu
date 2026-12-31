"""Chinese US-company headlines from Sina's ticker-specific public archives."""

from __future__ import annotations

import logging
import re
import unicodedata
from datetime import datetime

import httpx

from .news import CST, Story, _headline, _now, _read, _recent, _safe_link

_ARCHIVE = "https://biz.finance.sina.com.cn/usstock/usstock_news.php"
_LOG = logging.getLogger(__name__)

# Match actual issuer aliases only. A page also carries sector and market news,
# and may use an empty company heading, so validate the page's ticker too.
_NAMES = {
    "AAPL": (r"苹果(?!期货|现货|种植|产区|产量|果园|批发|主产|价格指数)", "Apple"),
    "MSFT": ("微软", "Microsoft"),
    "TSLA": ("特斯拉", "Tesla"),
    "NVDA": ("英伟达|辉达", "NVIDIA"),
    "AMZN": (r"亚马逊(?!河|雨林|流域|丛林|森林)", "Amazon"),
    "META": ("脸书", "Meta|Facebook"),
    "GOOGL": ("谷歌", "Alphabet|Google|GOOG"),
    "AMD": ("超威半导体|美国超微半导体|超微半导体", "Advanced Micro Devices"),
}
_ISSUER = {
    symbol: re.compile(
        rf"(?:{han})|(?<![A-Za-z0-9_])(?:{latin}|{symbol})(?![A-Za-z0-9_])",
        re.IGNORECASE | re.ASCII,
    )
    for symbol, (han, latin) in _NAMES.items()
}
_TICKER = re.compile(r"""\bvar\s+symbol\s*=\s*['"]([A-Z]{1,10})['"]\s*;""")
_HAN = re.compile(r"[\u3400-\u9fff]")
_ITEM = re.compile(
    r"""<li>\s*<span\s+class=['"]xb_list_r['"]>\s*([^<>|]{0,80})\|"""
    r"\s*(\d{4})年(\d{1,2})月(\d{1,2})日\s+(\d{2}):(\d{2})\s*</span>\s*"
    r"""<a\b[^>]{0,400}?\bhref=['"]([^'"]{1,1000})['"][^>]{0,300}>([^<>]{1,500})</a>""",
    re.IGNORECASE,
)


def _parse(body: bytes, symbol: str) -> list[Story]:
    try:
        html = body.decode("utf-8-sig")
    except UnicodeDecodeError:
        html = body.decode("gb18030")
    ticker = _TICKER.search(html)
    if ticker is None or ticker[1] != symbol:
        raise ValueError("Sina returned a different or unidentifiable issuer")
    rows = []
    for match in _ITEM.finditer(html):
        source, year, month, day, hour, minute, link, raw = match.groups()
        title = _headline(raw)
        norm = unicodedata.normalize("NFKC", title)
        if not (
            _HAN.search(norm) and _ISSUER[symbol].search(norm) and _safe_link(link)
        ):
            continue
        publisher = _headline("新浪财经 · " + source.strip())
        if not source.strip() or not publisher or len(publisher) > 80:
            continue
        try:
            stamp = datetime(
                int(year), int(month), int(day), int(hour), int(minute), tzinfo=CST
            )
        except ValueError:
            continue
        rows.append(
            {
                "symbol": symbol,
                "title": title,
                "link": link,
                "publisher": publisher,
                "published_at": stamp.isoformat(),
            }
        )
    return rows


def fetch(symbol: str, name: str) -> list[Story]:
    """Return at most 30 unique eligible headlines for a supported US ticker.

    The display name is never interpolated into a URL or used to widen matching.
    Only metadata is consumed. No article links are followed.
    """
    if symbol not in _NAMES or not isinstance(name, str) or not name.strip():
        raise ValueError("Expected an allowlisted US ticker and its display name")
    urls = [f"{_ARCHIVE}?symbol={symbol}"] + [
        f"{_ARCHIVE}?pageIndex={index}&symbol={symbol}&type=1" for index in (2, 3)
    ]
    now = _now()
    rows: list[Story] = []
    failures = 0
    with httpx.Client(
        timeout=8, follow_redirects=False, headers={"User-Agent": "VectorResearch/1.0"}
    ) as client:
        for url in urls:
            try:
                page = _parse(_read(client, url), symbol)
            except (httpx.HTTPError, ValueError) as exc:
                failures += 1
                _LOG.warning(
                    "Sina archive unavailable for %s (%s)", symbol, type(exc).__name__
                )
                continue
            rows = _recent(rows + page, now)
            if len(rows) >= 30:
                break
    if failures == len(urls):
        raise RuntimeError(f"No Sina company news pages available for {symbol}")
    return rows
