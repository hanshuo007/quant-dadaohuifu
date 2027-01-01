"""Refresh exchange-listed equity search data. Keep the old file on partial downloads."""

from __future__ import annotations

import argparse
import csv
import io
import json
import re
import tempfile
from collections import Counter
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile

import httpx

SH = (
    "https://query.sse.com.cn/sseQuery/commonQuery.do?STOCK_TYPE={board}&REG_PROVINCE="
    "&CSRC_CODE=&STOCK_CODE=&sqlId=COMMON_SSE_CP_GPJCTPZ_GPLB_GP_L&pageHelp.pageSize=4000"
    "&pageHelp.pageNo=1&pageHelp.beginPage=1&pageHelp.cacheSize=1&isPagination=true"
)
SZ = (
    "https://www.szse.cn/api/report/ShowReport?SHOWTYPE=xlsx&CATALOGID=1110&TABKEY=tab1"
)
BJ = (
    "https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/"
    "Market_Center.getHQNodeData?page={page}&num=100&sort=symbol&asc=1&node=hs_a&symbol=&_s_r_a=init"
)
NASDAQ = "https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqlisted.txt"
OTHER = "https://www.nasdaqtrader.com/dynamic/SymDir/otherlisted.txt"
MIRRORS = {
    NASDAQ: ("nasdaq-listings", "nasdaq-listed-symbols.csv"),
    OTHER: ("nyse-other-listings", "other-listed.csv"),
}
VENUES = {
    "N": "NYSE",
    "A": "AMEX",
    "P": "ARCA",
    "Z": "BATS",
    "V": "IEX",
    "F": "TXSE",
    "M": "NYSE Texas",
}
MIN_COUNTS = {
    "SH": 2100,
    "SZ": 2700,
    "BJ": 300,
    "NASDAQ": 3200,
    "NYSE": 2200,
    "AMEX": 210,
}
CN_SYMBOLS = {
    "SH": r"6[0-9]{5}",
    "SZ": r"[03][0-9]{5}",
    "BJ": r"(?:[48][0-9]|92)[0-9]{4}",
}
US_SYMBOL = r"[A-Z][A-Z0-9]{0,9}(?:[.][A-Z0-9]{1,4})?"
NON_EQUITY = re.compile(
    r"\b(?:warrants?|rights?|ETNs?|ETFs?|notes?|debentures?|mortgage bonds?|"
    r"(?:equity|corporate) units?)\b| - Units?\b|\bUnits?,?\s+each consisting",
    re.IGNORECASE,
)


def _get(url: str, referer: str = "") -> bytes:
    headers = {"User-Agent": "Mozilla/5.0"}
    if referer:
        headers["Referer"] = referer
    with httpx.Client(transport=httpx.HTTPTransport(retries=2), timeout=25) as client:
        response = client.get(url, headers=headers)
        response.raise_for_status()
        return response.content


def _listing(symbol: str, name: str, exchange: str, *aliases: str) -> dict:
    if not re.fullmatch(CN_SYMBOLS.get(exchange, US_SYMBOL), symbol):
        raise ValueError(f"Invalid {exchange} symbol {symbol!r}")
    name = " ".join(name.split())
    if (
        not name
        or name == "-"
        or len(name) > 400
        or not name.isprintable()
        or re.search(r"[<>]", name)
    ):
        raise ValueError(f"Invalid security name for {symbol}")
    row = {"symbol": symbol, "name": name, "exchange": exchange}
    cleaned = dict.fromkeys(" ".join(x.split()) for x in aliases if x)
    names = [
        x
        for x in cleaned
        if x not in (symbol, name, "-", "")
        and x.isprintable()
        and not re.search(r"[<>]", x)
    ]
    if names:
        row["aliases"] = names
    return row


def shanghai(raw: bytes) -> list[dict]:
    page = json.loads(raw)["pageHelp"]
    if len(page["data"]) != int(page["total"]):
        raise ValueError("Incomplete Shanghai board")
    return [
        _listing(
            r["A_STOCK_CODE"],
            r["SEC_NAME_CN"],
            "SH",
            r["FULL_NAME"],
            r.get("FULL_NAME_IN_ENGLISH"),
        )
        for r in page["data"]
        if r["DELIST_DATE"] in ("-", None, "")
        and r["STATE_CODE"] != "3"
        and r["LIST_DATE"] != "-"
    ]


def shenzhen(raw: bytes) -> list[dict]:
    # The exchange emits inline strings. Verify the column layout before interpreting codes.
    with ZipFile(io.BytesIO(raw)) as archive:
        sheet = archive.getinfo("xl/worksheets/sheet1.xml")
        if sheet.file_size > 32_000_000:
            raise ValueError("Unexpectedly large Shenzhen sheet")
        xml = archive.read(sheet)
    if b"<!DOCTYPE" in xml or b"<!ENTITY" in xml:
        raise ValueError("Unexpected XML declarations in Shenzhen sheet")
    rows = (
        ["".join(c.itertext()).strip() for c in row]
        for row in ElementTree.fromstring(xml).iterfind(".//{*}row")
    )
    header = next(rows)
    if header[1:3] != ["公司全称", "英文名称"] or header[4:6] != ["A股代码", "A股简称"]:
        raise ValueError("Unexpected Shenzhen columns")
    return [
        _listing(r[4], r[5], "SZ", r[1], r[2]) for r in rows if r[4] not in ("", "-")
    ]


def beijing() -> list[dict]:
    # The national feed sorts by exchange prefix and code. Stop at the first Shanghai row.
    results = []
    last = ""
    for page in range(1, 21):
        records = json.loads(_get(BJ.format(page=page)))
        for r in records:
            symbol = r["symbol"]
            if symbol <= last or symbol[2:] != r["code"]:
                raise ValueError("Unexpected ordering in Beijing data")
            if symbol.startswith("sh"):
                return results
            if not symbol.startswith("bj"):
                raise ValueError("Unexpected exchange in Beijing data")
            results.append(_listing(r["code"], r["name"], "BJ"))
            last = symbol
        if len(records) != 100:
            break
    raise ValueError("Incomplete Beijing data")


def us_listings(raw: bytes, nasdaq: bool, *, mirror: bool = False) -> list[dict]:
    lines = raw.decode("utf-8-sig").strip().splitlines()
    if not mirror and (not lines or not lines[-1].startswith("File Creation Time:")):
        raise ValueError("Incomplete Nasdaq Trader directory")
    rows = csv.DictReader(
        lines if mirror else lines[:-1], delimiter="," if mirror else "|"
    )
    results = []
    for r in rows:
        if r["Test Issue"] != "N" or r["ETF"] != "N" or r.get("NextShares", "N") != "N":
            continue
        ticker = r["Symbol" if nasdaq else "ACT Symbol"]
        name = r["Security Name"].strip()
        if ticker.endswith((".W", ".R", ".U")) or NON_EQUITY.search(name):
            continue
        venue = "NASDAQ" if nasdaq else VENUES[r["Exchange"]]
        symbol = ticker.replace("$", ".P")
        aliases = [ticker, ticker.replace(".", "-").replace("$", "-P-")]
        if nasdaq and " - " in name:
            name = name.split(" - ", 1)[0]
        results.append(_listing(symbol, name, venue, *aliases))
    return results


def _us_directory(url: str, local: Path | None) -> tuple[list[dict], str, str]:
    """Prefer official files. Pin the DataHub mirror to a dated revision if necessary."""
    try:
        raw = local.read_bytes() if local else _get(url)
        rows = us_listings(raw, nasdaq=url == NASDAQ)
        stamp = raw.splitlines()[-1].decode("ascii").split(": ", 1)[1][:8]
        return rows, url, datetime.strptime(stamp, "%m%d%Y").date().isoformat()
    except (httpx.HTTPError, ValueError):
        if local:
            raise
    repo, file = MIRRORS[url]
    meta = f"https://api.github.com/repos/datasets/{repo}/commits?path=data/{file}&per_page=1"
    commit = json.loads(_get(meta))[0]
    sha = commit["sha"]
    if not re.fullmatch("[a-f0-9]{40}", sha):
        raise ValueError("Invalid listing mirror revision")
    as_of = datetime.fromisoformat(commit["commit"]["committer"]["date"]).date()
    source = f"https://raw.githubusercontent.com/datasets/{repo}/{sha}/data/{file}"
    return (
        us_listings(_get(source), nasdaq=url == NASDAQ, mirror=True),
        source,
        as_of.isoformat(),
    )


def build(us_files: list[Path] | None = None) -> dict:
    stocks = []
    sources = [SH.format(board=1), SH.format(board=8), SZ, BJ.format(page=1)]
    dates = {}
    for board in (1, 8):
        raw = _get(
            SH.format(board=board),
            "https://www.sse.com.cn/assortment/stock/list/share/",
        )
        stocks.extend(shanghai(raw))
    stocks.extend(
        shenzhen(_get(SZ, "https://www.szse.cn/market/product/stock/list/index.html"))
    )
    stocks.extend(beijing())
    for i, url in enumerate((NASDAQ, OTHER)):
        rows, source, as_of = _us_directory(url, us_files[i] if us_files else None)
        stocks.extend(rows)
        sources.append(source)
        dates["nasdaq" if i == 0 else "other"] = as_of
    return {
        "generated_at": datetime.now(UTC).isoformat(timespec="seconds"),
        "sources": sources,
        "us_dates": dates,
        "stocks": sorted(stocks, key=lambda x: x["symbol"]),
    }


def save(data: dict, path: Path) -> None:
    stocks = data["stocks"]
    counts = Counter(r["exchange"] for r in stocks)
    if len({r["symbol"] for r in stocks}) != len(stocks):
        raise ValueError("Duplicate stock symbol")
    prior = Counter()
    previous = {}
    if path.is_file():
        previous = json.loads(path.read_bytes())
        prior.update(r["exchange"] for r in previous["stocks"])
    today = datetime.now(UTC).date()
    for directory in ("nasdaq", "other"):
        as_of = date.fromisoformat(data["us_dates"][directory])
        last = previous.get("us_dates", {}).get(directory)
        if last and as_of < date.fromisoformat(last):
            raise ValueError(f"Refusing to replace newer {directory} listings")
        if not today - timedelta(days=8) <= as_of <= today:
            raise ValueError(f"Stale or future {directory} directory")
    for exchange, minimum in MIN_COUNTS.items():
        if counts[exchange] < max(minimum, 0.97 * prior[exchange]):
            raise ValueError(f"Suspicious {exchange} coverage: {counts[exchange]}")
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(
        dir=path.parent, delete=False, mode="w", encoding="utf-8"
    ) as output:
        temp = Path(output.name)
    try:
        temp.write_text(
            json.dumps(data, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)
    print(f"Saved {len(stocks)} listings. {dict(counts)}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("catalog.json"))
    parser.add_argument(
        "--us-files",
        type=Path,
        nargs=2,
        metavar=("NASDAQ", "OTHER"),
        help="Read previously downloaded official Nasdaq Trader directories",
    )
    args = parser.parse_args()
    save(build(args.us_files), args.output)


if __name__ == "__main__":
    main()
