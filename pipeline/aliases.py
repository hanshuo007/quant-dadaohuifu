"""Match the provider's Chinese short name to the exact listed ticker. Discard prices."""
from __future__ import annotations
import argparse
import json
import logging
import re
import time
from pathlib import Path

import httpx

TICKER = re.compile(r"[A-Z][A-Z0-9]{0,9}(?:[.][A-Z0-9]{1,4})?")
EXTRA = {
    "GOOGL": ["谷歌", "谷歌A", "Google"], "GOOG": ["谷歌", "谷歌C", "Google"],
    "PDD": ["拼多多", "拼多多控股"], "V": ["维萨"], "DIS": ["迪士尼"],
    "BRK.B": ["伯克希尔哈撒韦", "伯克希尔B"], "BRK.A": ["伯克希尔哈撒韦", "伯克希尔A"],
    "JPM": ["摩根大通"], "BABA": ["阿里", "阿里巴巴"], "META": ["脸书", "Facebook"],
    "KO": ["可口可乐"], "NVDA": ["英伟达", "辉达"], "TSM": ["台积电"],
    "AMD": ["超威半导体", "超微半导体"], "PLTR": ["帕兰蒂尔"], "INTC": ["英特尔"],
}


def parse(raw: bytes, allowed: set[str]) -> dict[str, str]:
    result = {}
    for line in raw.splitlines():
        try:
            text = line.decode("gbk")
        except UnicodeDecodeError:
            continue
        m = re.fullmatch(r'v_us([A-Z0-9.]+)="\d+~([^~"<>]{1,72})~([A-Z0-9.]+)~[^"]*";', text.strip())
        if not m:
            continue
        symbol, name, code = m.groups()
        if symbol not in allowed or code.rpartition(".")[0] != symbol:
            continue
        if name.isprintable() and name.strip() and name.upper() != symbol:
            result[symbol] = name.strip()
    return result


def fetch(symbols: list[str]) -> dict[str, str]:
    result = {}
    symbols = sorted({s for s in symbols if TICKER.fullmatch(s)})
    with httpx.Client(timeout=8, follow_redirects=False) as client:
        failures = 0
        for pos in range(0, len(symbols), 96):
            part = symbols[pos:pos+96]
            try:
                url = "https://qt.gtimg.cn/q=" + ",".join("us"+s for s in part)
                r=client.get(url)
                if r.status_code in {403, 429}:
                    break
                r.raise_for_status()
                result.update(parse(r.content, set(part)))
                failures=0
            except httpx.HTTPError:
                failures+=1
                if failures>=3:
                    break
            time.sleep(.25)
    return result


def enrich(rows: list[dict], names: dict[str, str]) -> None:
    for row in rows:
        symbol=row["symbol"]
        aliases=[*EXTRA.get(symbol,[]), names.get(symbol), *row.get("aliases",[])]
        values=list(dict.fromkeys(s for s in aliases if s and s!=row["name"] and s!=symbol))
        if values:
            row["aliases"]=values


def main() -> None:
    parser=argparse.ArgumentParser()
    parser.add_argument("--catalog",type=Path,default=Path("catalog.json"))
    parser.add_argument("--file",type=Path,default=Path("aliases.json"))
    args=parser.parse_args()
    data=json.loads(args.catalog.read_bytes())
    rows=data["stocks"]
    symbols={r["symbol"] for r in rows if TICKER.fullmatch(r["symbol"])}
    previous=json.loads(args.file.read_bytes()) if args.file.is_file() else {}
    names={k:v for k,v in previous.items() if k in symbols}
    names.update(fetch(sorted(symbols-set(names))))
    enrich(rows,names)
    logging.info("Matched %d US aliases",len(names))
    args.file.write_text(json.dumps(names,ensure_ascii=False,sort_keys=True), encoding="utf-8")
    args.catalog.write_text(json.dumps(data,ensure_ascii=False,separators=(",",":")),encoding="utf-8")


if __name__=="__main__":
    main()
