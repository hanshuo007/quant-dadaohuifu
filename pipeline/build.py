"""Build a timestamped, strictly validated public index of Chinese headline scores."""
from __future__ import annotations

import argparse
import hashlib
import json
import logging
import os
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.parse import urlparse

import requests
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator

from .market import WATCHLIST as CN_STOCKS, US_WATCHLIST
from .news import fetch
from .us_news import fetch as fetch_us

WATCHLIST = {**CN_STOCKS, **US_WATCHLIST}

LOG = logging.getLogger(__name__)
MODEL = 'yiyanghkust/finbert-tone-chinese'
REVISION = 'e91b1a3af10e1e8c9c03429d3cd7d5e9a1c8000d'
ASSETS = {
    'model.safetensors': '0c25b105902f90d1e039d511944af4f49d1490f6698e701f2704a714ca74e66b',
    'config.json': '4b9eb1fc46e979f0177934b4ce798591a86fb5817459854a83e0ba0517f12ec2',
    'vocab.txt': '45bbac6b341c319adc98a532532882e91a9cefc0329aa57bac9ae761c27b291c',
    'tokenizer_config.json': 'cfcc4a4dd9757a0ebb06c5ec8056d7dd4cb1eda36ca3609e4cfa7922c3b9f003',
    'special_tokens_map.json': 'b6d346be366a7d1d48332dbc9fdf3bf8960b5d879522b7799ddba59e76237ee3',
}


def verify_model(root: Path) -> None:
    """Use immutable model files without executing downloaded Python or pickle."""
    root.mkdir(parents=True, exist_ok=True)
    for name, reference in ASSETS.items():
        path = root / name
        if not path.exists():
            temporary = root / (name + '.part')
            with requests.get(f'https://huggingface.co/{MODEL}/resolve/{REVISION}/{name}',
                              stream=True, timeout=(10, 90)) as response:
                response.raise_for_status()
                with temporary.open('wb') as out:
                    for chunk in response.iter_content(1024 * 1024):
                        out.write(chunk)
            with temporary.open('rb') as src:
                if hashlib.file_digest(src, 'sha256').hexdigest() != reference:
                    raise ValueError(f'Bad model checksum: {name}')
            temporary.replace(path)
        with path.open('rb') as src:
            if hashlib.file_digest(src, 'sha256').hexdigest() != reference:
                raise ValueError(f'Unexpected model contents: {name}')


class Strict(BaseModel):
    model_config = ConfigDict(extra='forbid', allow_inf_nan=False, strict=True)


class Score(Strict):
    sentiment_score: float = Field(ge=-1, le=1)
    confidence: float = Field(ge=0, le=1)
    catalyst_type: str = Field(min_length=1, max_length=30)
    reasoning: str = Field(min_length=1, max_length=500)
    probabilities: list[float] = Field(min_length=3, max_length=3)

    @model_validator(mode='after')
    def distribution(self) -> Score:
        values = self.probabilities
        if min(values) < 0 or max(values) > 1 or abs(sum(values)-1) > 1e-5:
            raise ValueError('Invalid probabilities')
        if abs(self.sentiment_score-(values[1]-values[2])) > 1e-5 or abs(self.confidence-max(values)) > 1e-5:
            raise ValueError('Inconsistent classifier result')
        return self


class Story(Strict):
    symbol: str
    title: str = Field(min_length=4, max_length=250)
    link: str = Field(max_length=1024)
    publisher: str = Field(max_length=80)
    published_at: AwareDatetime
    available_at: AwareDatetime
    analysis: Score

    @field_validator('link')
    @classmethod
    def trusted_origin(cls, value: str) -> str:
        u = urlparse(value)
        if u.scheme != 'https' or not (u.netloc.endswith('.sina.com.cn') or u.netloc.endswith('.sina.cn')
                                      or u.netloc == 'data.eastmoney.com'):
            raise ValueError('Untrusted news domain')
        return value

    @model_validator(mode='after')
    def validate_story(self) -> Story:
        if self.symbol not in WATCHLIST or self.available_at < self.published_at:
            raise ValueError('Invalid stock or publication time')
        return self


class Feed(Strict):
    model: str
    revision: str
    generated_at: AwareDatetime
    stories: list[Story] = Field(min_length=1, max_length=8000)
    updated: dict[str, AwareDatetime]


def classify(title: str, probabilities: list[float]) -> Score:
    category = next((category for pattern, category in (
        ('净利|业绩|营收|财报|季报|年报|快报|预盈|预亏', '经营业绩'),
        ('回购|分红|派息|增持|减持|股东|股权|股份', '股东动态'),
        ('处罚|问询|立案|诉讼|监管|违规|审核', '监管与诉讼'),
        ('订单|发布|合作|产能|项目|新品|投产|签约', '产品与业务'),
        ('收购|重组|投资|募资|融资|可转债', '投融资'),
        ('股价|涨停|资金|跌停|龙虎榜|成交|市值', '市场交易'),
    ) if re.search(pattern, title)), '公司动态')
    neutral, positive, negative = (float(x) for x in probabilities)
    values = [neutral, positive, negative]
    winner = ['中性', '正面', '负面'][values.index(max(values))]
    return Score(sentiment_score=positive-negative, confidence=max(values),
                 probabilities=values, catalyst_type=category,
                 reasoning=f'标题语气偏{winner}。正面 {positive:.1%}，中性 {neutral:.1%}，负面 {negative:.1%}。')


def collect(symbol: str) -> list[dict[str, str]]:
    try:
        return (fetch_us if symbol in US_WATCHLIST else fetch)(symbol, WATCHLIST[symbol])
    except RuntimeError:
        LOG.warning('No news service available for %s', symbol)
        return []


def build(root: Path, prior: Feed | None) -> Feed:
    from .finbert import predict

    verify_model(root)
    now = datetime.now(UTC)
    if prior and (prior.model != MODEL or prior.revision != REVISION or prior.generated_at > now):
        raise ValueError('Incompatible prior feed')
    index = {(s.symbol, s.link, s.title): s for s in (prior.stories if prior else [])
             if now-timedelta(days=720) <= s.published_at <= s.available_at <= now}
    with ThreadPoolExecutor(max_workers=3) as pool:
        groups = dict(zip(WATCHLIST, pool.map(collect, WATCHLIST), strict=True))
    updated = dict(prior.updated) if prior else {}
    pending: dict[tuple[str,str,str],dict[str,str]] = {}
    for symbol, rows in groups.items():
        if not rows:
            continue
        updated[symbol] = datetime.now(UTC)
        for item in rows:
            key = (item['symbol'], item['link'], item['title'])
            if key not in index:
                pending[key] = item
    if not any(groups.values()):
        raise RuntimeError('No successful provider responses, keeping previous release')
    if pending:
        predictions = predict(root, [r['title'] for r in pending.values()])
        scored = datetime.now(UTC)
        for (key, item), probs in zip(pending.items(), predictions, strict=True):
            index[key] = Story(**{**item, 'published_at':datetime.fromisoformat(item['published_at'])},
                               available_at=scored, analysis=classify(item['title'], probs))
    stories: list[Story] = []
    for symbol in WATCHLIST:
        rows = [r for r in index.values() if r.symbol == symbol]
        rows.sort(key=lambda r:r.published_at, reverse=True)
        if not rows:
            raise RuntimeError(f'Missing news for {symbol}')
        stories.extend(rows[:500])
        LOG.info('%s: %d indexed stories, %d retrieved', symbol, len(rows),len(groups[symbol]))
    return Feed(model=MODEL, revision=REVISION, generated_at=datetime.now(UTC), stories=stories, updated=updated)


def main() -> None:
    parser=argparse.ArgumentParser()
    parser.add_argument('--model-dir', type=Path, required=True)
    parser.add_argument('--output', type=Path, default=Path('news.json'))
    parser.add_argument('--merge-live',action='store_true')
    args=parser.parse_args()
    prior = Feed.model_validate_json(args.output.read_bytes()) if args.output.exists() else None
    if args.merge_live:
        r = requests.get('https://quant.dadaohuifu.cn/news.json', timeout=25,allow_redirects=False)
        r.raise_for_status()
        remote = Feed.model_validate_json(r.content)
        if prior is None or remote.generated_at > prior.generated_at:
            prior = remote
    result = build(args.model_dir, prior)
    output = args.output.with_suffix('.tmp')
    output.write_text(result.model_dump_json(),encoding='utf-8')
    Feed.model_validate_json(output.read_bytes())
    os.replace(output, args.output)


if __name__ == '__main__':
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
    main()
