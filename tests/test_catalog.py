import io
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from zipfile import ZipFile

import pytest

from pipeline import catalog


def test_published_directory_covers_both_markets():
    path = Path(__file__).resolve().parents[1] / "catalog.json"
    data = json.loads(path.read_bytes())
    assert datetime.fromisoformat(data["generated_at"]).tzinfo is not None
    assert all(url.startswith("https://") for url in data["sources"])
    by_symbol = {r["symbol"]: r for r in data["stocks"]}
    assert len(by_symbol) == len(data["stocks"])
    for venue, minimum in catalog.MIN_COUNTS.items():
        assert sum(r["exchange"] == venue for r in by_symbol.values()) >= minimum
    for symbol, name, venue in (
        ("600519", "贵州茅台", "SH"),
        ("688981", "中芯国际", "SH"),
        ("000001", "平安银行", "SZ"),
        ("300750", "宁德时代", "SZ"),
        ("920000", "安徽凤凰", "BJ"),
        ("AAPL", "Apple", "NASDAQ"),
        ("BRK.B", "Berkshire", "NYSE"),
    ):
        assert name in by_symbol[symbol]["name"]
        assert by_symbol[symbol]["exchange"] == venue
    assert "BRK-B" in by_symbol["BRK.B"]["aliases"]


def test_us_directory_filters_instruments_and_preserves_equity_classes():
    raw = b"""ACT Symbol|Security Name|Exchange|ETF|Test Issue
BRK.B|Berkshire Hathaway Inc. New Common Stock|N|N|N
BAC$B|Bank of America Preferred Stock|N|N|N
ET|Energy Transfer LP Common Units|F|N|N
ABC.W|Company Warrant|N|N|N
XYZ|Fund|P|Y|N
ACQ|Acquisition Units, each consisting of shares|A|N|N
TEST|Testing|A|N|Y
ABCD|Test 6% Senior Notes due 2031|N|N|N
File Creation Time: 1231202618:01||||
"""
    rows = catalog.us_listings(raw, nasdaq=False)
    assert [r["symbol"] for r in rows] == ["BRK.B", "BAC.PB", "ET"]
    assert rows[0]["aliases"] == ["BRK-B"]
    assert "BAC$B" in rows[1]["aliases"]
    assert rows[2]["exchange"] == "TXSE"
    with pytest.raises(ValueError, match="Incomplete"):
        catalog.us_listings(raw.split(b"File Creation")[0], nasdaq=False)


def test_mirror_uses_fixed_revision_when_official_directory_unavailable(monkeypatch):
    sha = "1" * 40

    def fetch(url):
        if url == catalog.NASDAQ:
            return b"<html>Unavailable</html>"
        if url.startswith("https://api.github.com/"):
            return json.dumps(
                [
                    {
                        "sha": sha,
                        "commit": {"committer": {"date": "2026-12-31T05:00:00Z"}},
                    }
                ]
            ).encode()
        assert sha in url
        return b"Symbol,Security Name,ETF,Test Issue,NextShares\nAAPL,Apple Inc. - Common Stock,N,N,N\n"

    monkeypatch.setattr(catalog, "_get", fetch)
    rows, source, stamp = catalog._us_directory(catalog.NASDAQ, None)
    assert stamp == "2026-12-31" and sha in source
    assert rows == [{"symbol": "AAPL", "name": "Apple Inc.", "exchange": "NASDAQ"}]


@pytest.mark.parametrize(
    "symbol,name", [("bad ticker", "Name"), ("ABC", "<script>"), ("AAPL", "")]
)
def test_invalid_symbol_and_name_rejected(symbol, name):
    with pytest.raises(ValueError):
        catalog._listing(symbol, name, "NASDAQ")


def test_shanghai_excludes_delisted_and_rejects_missing_pages():
    row = {
        "A_STOCK_CODE": "600000",
        "SEC_NAME_CN": "浦发银行",
        "FULL_NAME": "上海浦东发展银行股份有限公司",
        "STATE_CODE": "2",
        "LIST_DATE": "19991110",
        "DELIST_DATE": "-",
    }
    page = {"total": 2, "data": [row, dict(row, DELIST_DATE="20191231")]}
    assert len(catalog.shanghai(json.dumps({"pageHelp": page}).encode())) == 1
    page["total"] = 3
    with pytest.raises(ValueError, match="Incomplete"):
        catalog.shanghai(json.dumps({"pageHelp": page}).encode())


def test_shenzhen_retains_leading_zeroes():
    raw = io.BytesIO()
    rows = [
        ["板块", "公司全称", "英文名称", "注册地址", "A股代码", "A股简称"],
        ["主板", "平安银行股份有限公司", "Ping An Bank", "深圳", "000001", "平安银行"],
    ]
    with ZipFile(raw, "w") as archive:
        xml = "".join(
            "<row>" + "".join(f"<c><is><t>{cell}</t></is></c>" for cell in r) + "</row>"
            for r in rows
        )
        archive.writestr("xl/worksheets/sheet1.xml", f"<worksheet>{xml}</worksheet>")
    assert catalog.shenzhen(raw.getvalue())[0]["symbol"] == "000001"


def test_beijing_requires_complete_sorted_pages(monkeypatch):
    first = [
        {"symbol": f"bj920{i:03d}", "code": f"920{i:03d}", "name": str(i)}
        for i in range(100)
    ]
    final = [{"symbol": "sh600000", "code": "600000", "name": "浦发银行"}]
    pages = iter([first, final, first, first])
    monkeypatch.setattr(catalog, "_get", lambda url: json.dumps(next(pages)).encode())
    assert len(catalog.beijing()) == 100
    with pytest.raises(ValueError, match="ordering"):
        catalog.beijing()


def test_incomplete_older_or_duplicate_refresh_preserves_previous_file(
    tmp_path, monkeypatch
):
    path = tmp_path / "catalog.json"
    today = datetime.now(UTC).date()
    dates = {"nasdaq": today.isoformat(), "other": today.isoformat()}
    monkeypatch.setattr(catalog, "MIN_COUNTS", {"BJ": 1})
    stock = {"symbol": "920000", "exchange": "BJ", "name": "安徽凤凰"}
    prior = {"stocks": [stock, dict(stock, symbol="920001")], "us_dates": dates}
    catalog.save(prior, path)
    initial = path.read_bytes()
    for data in [
        dict(prior, stocks=[]),
        dict(prior, stocks=[stock]),
        dict(prior, stocks=[stock, stock]),
        dict(
            prior, us_dates=dict(dates, nasdaq=(today - timedelta(days=1)).isoformat())
        ),
        dict(
            prior, us_dates=dict(dates, other=(today + timedelta(days=1)).isoformat())
        ),
    ]:
        with pytest.raises(ValueError):
            catalog.save(data, path)
        assert path.read_bytes() == initial
