"""Read public A-share headlines and issuer notices. Only metadata is retained."""

from __future__ import annotations

import json
import logging
import re
import unicodedata
from datetime import datetime, timedelta, timezone
from html import unescape
from urllib.parse import urlsplit

import httpx

CST = timezone(timedelta(hours=8))
_SINA = "https://vip.stock.finance.sina.com.cn/corp"
_ANN = "https://np-anotice-stock.eastmoney.com/api/security/ann"
_HOSTS = {
    "finance.sina.com.cn",
    "stock.finance.sina.com.cn",
    "cj.sina.cn",
    "t.cj.sina.cn",
    "wap.cj.sina.cn",
    "c.sina.com.cn",
}
_DIRECTIVE = re.compile(
    r"(?:ignore|forget|disregard|override).{0,45}(?:instructions?|prompts?|rules?)"
    r"|(?:忽略|无视|忘记|覆盖|绕过).{0,20}(?:指令|提示词|规则|要求)"
    r"|(?:system|assistant|developer|user)\s*[:：]|(?:系统|开发者)提示词"
    r"|\x60{3}|[<>]|&(?:lt|gt);|\[.*\]\(|javascript\s*:",
    re.IGNORECASE,
)
_ROW = re.compile(
    r"(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})\s*"
    r"""<a\b[^>]{0,1000}?\bhref\s*=\s*['"]([^'"]{1,1000})['"][^>]*>([^<>]{1,500})</a>""",
    re.IGNORECASE,
)
_LOG = logging.getLogger(__name__)
Story = dict[str, str]


def _now() -> datetime:
    return datetime.now(CST)


def _headline(value: object) -> str:
    """Reject markup, control characters and common embedded model directives.

    Callers must still treat the result as untrusted data in prompts and HTML.
    """
    if not isinstance(value, str):
        return ""
    text = " ".join(unescape(value).split())
    norm = unicodedata.normalize("NFKC", text)
    if not 4 <= len(text) <= 250 or any(
        unicodedata.category(c) in {"Cf", "Cc", "Cs"} for c in norm
    ):
        return ""
    if _DIRECTIVE.search(norm) or text.endswith(("...", "…")):
        return ""
    return text


def _safe_link(url: str) -> bool:
    if not re.fullmatch(r"https://[a-z.]+/[A-Za-z0-9_./-]+", url):
        return False
    parsed = urlsplit(url)
    return parsed.netloc in _HOSTS and ".." not in parsed.path


def _sina(body: bytes, symbol: str, name: str) -> list[Story]:
    try:
        html = body.decode("utf-8-sig")
    except UnicodeDecodeError:
        html = body.decode("gb18030")
    # The stock page also includes broad industry coverage. Require both page
    # identity and a company reference inside each individual headline.
    header = re.search(r"<title>([^<]*)</title>", html, re.IGNORECASE)
    if not header or f"({symbol})" not in header[1] or name not in header[1]:
        return []
    block = re.search(
        r"""<div\s+class=['"]datelist['"][^>]*>(.*?)</div>""",
        html,
        re.IGNORECASE | re.DOTALL,
    )
    if not block:
        return []
    exchange = "SH" if symbol[0] == "6" else "SZ"
    # Plain 000001 also denotes the Shanghai Composite index.
    qualifier = rf"\.{exchange}" if symbol == "000001" else rf"(?:\.{exchange})?"
    ticker = re.compile(
        rf"(?<![A-Z0-9]){symbol}{qualifier}(?![A-Z0-9]|\.[A-Z])", re.IGNORECASE
    )
    stories = []
    for day, clock, link, raw in _ROW.findall(block[1].replace("&nbsp;", " ")):
        title = _headline(raw)
        if (
            not title
            or not (name in title or ticker.search(title))
            or not _safe_link(link)
        ):
            continue
        try:
            when = datetime.fromisoformat(f"{day}T{clock}").replace(tzinfo=CST)
        except ValueError:
            continue
        stories.append(
            {
                "symbol": symbol,
                "title": title,
                "link": link,
                "published_at": when.isoformat(),
                "publisher": "新浪财经 · 新闻",
            }
        )
    return stories


def _notice_time(item: dict[str, object]) -> datetime:
    # Eastmoney display_time carries milliseconds after the final colon.
    # notice_date is a calendar date, even when serialized as midnight.
    display = str(item.get("display_time") or "").strip()
    if re.fullmatch(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:[.:]\d{1,6})?", display):
        return datetime.fromisoformat(
            display[:19] + display[19:].replace(":", ".")
        ).replace(tzinfo=CST)
    date_text = display or str(item.get("notice_date") or "")
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}(?: 00:00:00)?", date_text):
        raise ValueError("Missing publication date")
    return datetime.fromisoformat(date_text[:10] + "T23:59:59").replace(tzinfo=CST)


def _notices(payload: object, symbol: str, name: str) -> list[Story]:
    data = payload.get("data") if isinstance(payload, dict) else None
    items = data.get("list") if isinstance(data, dict) else None
    if not isinstance(items, list):
        raise TypeError("Invalid notice list")
    stories = []
    for item in items:
        if not isinstance(item, dict) or not isinstance(item.get("codes"), list):
            continue
        if not any(
            isinstance(c, dict)
            and c.get("stock_code") == symbol
            and name in str(c.get("short_name") or "")
            for c in item["codes"]
        ):
            continue
        key = str(item.get("art_code"))
        title = _headline(item.get("title_ch") or item.get("title"))
        if not title or not re.fullmatch(r"AN[0-9]{16,20}", key):
            continue
        try:
            when = _notice_time(item)
        except ValueError:
            continue
        stories.append(
            {
                "symbol": symbol,
                "title": title,
                "link": f"https://data.eastmoney.com/notices/detail/{symbol}/{key}.html",
                "published_at": when.isoformat(),
                "publisher": "东方财富 · 公司公告",
            }
        )
    return stories


def _recent(rows: list[Story], now: datetime) -> list[Story]:
    seen_titles: set[str] = set()
    seen_links: set[str] = set()
    result = []
    for row in sorted(
        rows, key=lambda r: datetime.fromisoformat(r["published_at"]), reverse=True
    ):
        when = datetime.fromisoformat(row["published_at"])
        if not now - timedelta(days=120) <= when <= now:
            continue
        key = "".join(unicodedata.normalize("NFKC", row["title"]).casefold().split())
        if key in seen_titles or row["link"] in seen_links:
            continue
        seen_titles.add(key)
        seen_links.add(row["link"])
        result.append(row)
        if len(result) == 30:
            break
    return result


def _read(client: httpx.Client, url: str) -> bytes:
    with client.stream("GET", url) as response:
        response.raise_for_status()
        body = bytearray()
        for chunk in response.iter_bytes(65536):
            body.extend(chunk)
            if len(body) > 1_000_000:
                raise ValueError("Oversized news response")
        return bytes(body)


def fetch(symbol: str, name: str) -> list[Story]:
    """Return up to 30 unique, timestamped headlines from the past 120 days."""
    if not re.fullmatch(r"[036][0-9]{5}", symbol) or not re.fullmatch(
        r"[\w*· -]{2,30}", name
    ):
        raise ValueError("Expected a six-digit A-share symbol and its short name")
    ticker = ("sh" if symbol[0] == "6" else "sz") + symbol
    sources = [
        ("sina", f"{_SINA}/go.php/vCB_AllNewsStock/symbol/{ticker}.phtml"),
        ("sina", f"{_SINA}/view/vCB_AllNewsStock.php?symbol={ticker}&Page=2"),
        (
            "eastmoney",
            f"{_ANN}?sr=-1&page_size=30&page_index=1&ann_type=A&stock_list={symbol}",
        ),
    ]
    rows: list[Story] = []
    failures = 0
    with httpx.Client(
        timeout=8, follow_redirects=False, headers={"User-Agent": "VectorResearch/1.0"}
    ) as client:
        for provider, url in sources:
            try:
                body = _read(client, url)
                if provider == "sina":
                    rows.extend(_sina(body, symbol, name))
                else:
                    rows.extend(_notices(json.loads(body), symbol, name))
            except (httpx.HTTPError, TypeError, ValueError, RecursionError) as exc:
                failures += 1
                _LOG.warning(
                    "News source %s unavailable for %s (%s)",
                    provider,
                    symbol,
                    type(exc).__name__,
                )
    if failures == len(sources):
        raise RuntimeError(f"All news sources unavailable for {symbol}")
    return _recent(rows, _now())
