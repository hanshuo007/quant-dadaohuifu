"""Guard the public terminal shell independently of quotes and model downloads."""

import re
from html.parser import HTMLParser
from pathlib import Path

SITE = Path(__file__).resolve().parents[1]
HTML = (SITE / "index.html").read_text(encoding="utf-8")
CSS = "\n".join(p.read_text(encoding="utf-8") for p in SITE.glob("*.css"))
APP = (SITE / "app.js").read_text(encoding="utf-8")


class Terminal(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ids = set()
        self.links = []
        self.in_header = False
        self.in_nav = False

    def handle_starttag(self, tag, attrs):
        props = dict(attrs)
        if "id" in props:
            assert props["id"] not in self.ids
            self.ids.add(props["id"])
        if tag == "header":
            self.in_header = True
        if tag == "nav":
            self.in_nav = True
        if self.in_header:
            assert tag not in {"svg", "i", "img", "canvas", "picture", "use"}
        if self.in_nav:
            assert tag in {"nav", "a"}
            if tag == "a":
                self.links.append(props["href"])

    def handle_endtag(self, tag):
        if tag == "nav":
            self.in_nav = False
        if tag == "header":
            self.in_header = False


def test_text_only_header_preserves_routes_and_controls():
    parser = Terminal()
    parser.feed(HTML)
    assert parser.links == ["#overview", "#paper", "#lab", "#control", "#news"]
    assert {route[1:] for route in parser.links} <= parser.ids
    assert {
        "cn",
        "us",
        "symbol",
        "company",
        "listing",
        "price",
        "delta",
        "update",
        "stamp",
        "quoteNote",
        "watch",
        "replay",
        "last",
        "toLab",
        "download",
        "run",
        "reset",
        "scoreNow",
        "lookback",
        "filter",
        "parameters",
        "overviewCurve",
        "position",
        "telemetry",
        "candles",
        "performance",
        "newsStatus",
    } <= parser.ids
    assert {"VECTOR", "PAPER", "舆情信号"} <= set(re.findall(r">([^<>]+)<", HTML))


def test_flat_surfaces_and_no_decorative_metric_paths():
    ui = HTML + CSS + APP + (SITE / "paper.js").read_text(encoding="utf-8")
    ui += (SITE / "mark.svg").read_text(encoding="utf-8")
    assert not re.search(
        r"\u2726|\u2728|\blime-|\bviolet\b|gradient\(", ui, re.IGNORECASE
    )
    assert not re.search(
        r"#(?:c1f874|c8f560|a3e635|39e3b0|bb99ff|c1a6ff|d8ff99)", ui, re.IGNORECASE
    )
    assert "createElementNS" not in APP
    assert not re.search(r"border-radius:\s*(?:[3-9]|\d{2,}|[\d.]+%)", CSS)
    for color in ["#0b0c0e", "#111316", "#22262e", "#e5e7eb", "#7d8590", "#1b1f27"]:
        assert color in CSS.lower()
    assert "tabular-nums" in CSS
