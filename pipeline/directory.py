"""Preserve the latest successfully published listings across scheduled runs."""
from __future__ import annotations
import json
import logging
from collections import Counter
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
from . import aliases, catalog


def healthy(data: dict) -> datetime:
    stamp = datetime.fromisoformat(data["generated_at"])
    rows = data["stocks"]
    counts = Counter(r["exchange"] for r in rows)
    if stamp > datetime.now(UTC) or len(rows) != len({r["symbol"] for r in rows}):
        raise ValueError("Invalid directory or duplicate symbols")
    if any(counts[k] < v for k, v in catalog.MIN_COUNTS.items()):
        raise ValueError("Incomplete stock directory")
    for r in rows:
        catalog._listing(r["symbol"],r["name"],r["exchange"],*r.get("aliases",[]))
    return stamp


def refresh(path: Path, names_path: Path) -> None:
    previous = json.loads(path.read_bytes())
    success = healthy(previous)
    with httpx.Client(transport=httpx.HTTPTransport(retries=2),timeout=25) as client:
        response = client.get("https://quant.dadaohuifu.cn/catalog.json")
        if response.status_code != 404:
            response.raise_for_status()
            published = response.json()
            if healthy(published) > success:
                previous,success = published,healthy(published)
                path.write_bytes(response.content)
    if datetime.now(UTC)-success < timedelta(hours=18):
        print("Using recent verified stock directory",success)
        return
    try:
        fresh = catalog.build()
        healthy(fresh)
        names = json.loads(names_path.read_bytes())
        old = {row["symbol"]:row for row in previous["stocks"]}
        for item in fresh["stocks"]:
            prior = old.get(item["symbol"])
            if prior and item["name"] == prior["name"] and item["exchange"] == prior["exchange"]:
                item["aliases"] = list(dict.fromkeys(item.get("aliases", []) + prior.get("aliases", [])))
            elif prior:
                names.pop(item["symbol"], None)
        missing = [r["symbol"] for r in fresh["stocks"] if r["symbol"] not in names and
                   aliases.TICKER.fullmatch(r["symbol"])]
        names.update(aliases.fetch(missing))
        aliases.enrich(fresh["stocks"], names)
        catalog.save(fresh,path)
    except Exception:
        logging.exception("Retaining previously verified directory from %s",success)


if __name__=="__main__":
    refresh(Path("catalog.json"),Path("aliases.json"))
