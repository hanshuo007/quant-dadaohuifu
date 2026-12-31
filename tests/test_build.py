"""Build contracts and time-of-availability checks. No network or model download."""

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from pydantic import ValidationError

from pipeline import build, finbert

_STOCKS = {
    "600519",
    "000001",
    "600036",
    "300750",
    "002594",
    "601318",
    "600900",
    "000858",
    "AAPL",
    "MSFT",
    "TSLA",
    "NVDA",
    "AMZN",
    "META",
    "GOOGL",
    "AMD",
}


def test_score_and_classification_order():
    score = build.classify("公司年度净利润增长", [0.2, 0.7, 0.1])
    assert score.sentiment_score == pytest.approx(0.6)
    assert score.confidence == 0.7
    assert score.catalyst_type == "经营业绩"
    assert "正面" in score.reasoning
    assert build.Score.model_validate_json(score.model_dump_json()) == score


@pytest.mark.parametrize(
    "changes",
    [
        {"sentiment_score": "0.6"},
        {"sentiment_score": -0.6},
        {"confidence": True},
        {"confidence": 0.8},
        {"confidence": float("inf")},
        {"probabilities": [0.2, 0.7]},
        {"probabilities": [0.2, 0.7, 0.1, 0]},
        {"probabilities": [0.0, 1.1, -0.1]},
        {"probabilities": [0.2, 0.7, 0.2]},
        {"probabilities": [0.2, 0.7, float("nan")]},
        {"reasoning": ""},
        {"catalyst_type": ""},
        {"unexpected_field": "ignored?"},
    ],
)
def test_inconsistent_or_untyped_scores_are_rejected(changes):
    data = build.classify("公司年度净利润增长", [0.2, 0.7, 0.1]).model_dump()
    with pytest.raises(ValidationError):
        build.Score.model_validate(data | changes)


@pytest.fixture
def prior(monkeypatch):
    # Isolate the incremental builder from nondeterministic provider availability.
    monkeypatch.setattr(build, "verify_model", lambda _path: None)
    published = datetime.now(UTC) - timedelta(days=7)
    stories = [
        build.Story(
            symbol=symbol,
            title=f"{name}测试标题",
            link=f"https://finance.sina.com.cn/stock/{symbol}/fixture.shtml",
            publisher="测试来源",
            published_at=published,
            available_at=published + timedelta(days=2),
            analysis=build.classify("公司动态", [0.75, 0.15, 0.1]),
        )
        for symbol, name in build.WATCHLIST.items()
    ]
    return build.Feed(
        model=build.MODEL,
        revision=build.REVISION,
        generated_at=published + timedelta(days=3),
        stories=stories,
        updated={s.symbol: s.available_at for s in stories},
    )


def test_strict_feed_and_story_validation(prior):
    data = prior.model_dump()
    for extra in [
        {"stories": []},
        {"generated_at": prior.generated_at.replace(tzinfo=None)},
        {"updated": {"AAPL": prior.generated_at.replace(tzinfo=None)}},
        {"undocumented": 1},
    ]:
        with pytest.raises(ValidationError):
            build.Feed.model_validate(data | extra)
    for invalid in [
        {"symbol": "UNKNOWN"},
        {"published_at": prior.generated_at},
        {"available_at": prior.generated_at.replace(tzinfo=None)},
        {"link": "http://finance.sina.com.cn/article"},
        {"link": "https://finance.sina.com.cn.invalid/article"},
        {"link": "javascript:alert(0)"},
        {"body": "No article body in the public feed"},
    ]:
        with pytest.raises(ValidationError):
            build.Feed.model_validate(
                data | {"stories": [data["stories"][0] | invalid]}
            )


def test_incremental_update_scores_only_new_items_and_preserves_first_seen(
    prior, monkeypatch, tmp_path
):
    existing = prior.stories[0]
    old = existing.model_dump(mode="json", exclude={"analysis", "available_at"})
    # The publisher revised the headline at the same URL. The new opinion may
    # only become observable when this build actually scores the revision.
    changed = old | {"title": existing.title + "修订版"}
    monkeypatch.setattr(
        build,
        "collect",
        lambda symbol: [old, changed, changed] if symbol == existing.symbol else [],
    )
    batches = []

    def predict(_root, titles):
        batches.append(titles)
        return [[0.1, 0.1, 0.8]]

    monkeypatch.setattr(finbert, "predict", predict)
    before = datetime.now(UTC)
    result = build.build(tmp_path, prior)
    assert batches == [[changed["title"]]]
    assert len(result.stories) == len(prior.stories) + 1
    assert all(story in result.stories for story in prior.stories)
    (revision,) = (s for s in result.stories if s.title == changed["title"])
    assert revision.published_at == existing.published_at
    assert (
        existing.available_at < before <= revision.available_at <= result.generated_at
    )
    assert revision.analysis.sentiment_score == pytest.approx(-0.7)
    assert result.updated[existing.symbol] >= before
    assert result.updated["AMD"] == prior.updated["AMD"]
    replay = build.build(tmp_path, result)
    assert replay.stories == result.stories
    assert len(batches) == 1


def test_invalid_prior_and_total_outage_fail_closed(prior, monkeypatch, tmp_path):
    monkeypatch.setattr(build, "collect", lambda _symbol: [])
    for change in (
        {"model": "other"},
        {"revision": "main"},
        {"generated_at": datetime.now(UTC) + timedelta(days=1)},
    ):
        with pytest.raises(ValueError):
            build.build(tmp_path, prior.model_copy(update=change))
    with pytest.raises(RuntimeError):
        build.build(tmp_path, prior)


def test_published_feed_covers_all_sixteen_companies():
    path = Path(__file__).resolve().parents[1] / "news.json"
    feed = build.Feed.model_validate_json(path.read_bytes())
    assert feed.model == build.MODEL and feed.revision == build.REVISION
    assert (
        set(build.WATCHLIST)
        == set(feed.updated)
        == {s.symbol for s in feed.stories}
        == _STOCKS
    )
    assert all(t <= feed.generated_at for t in feed.updated.values())
    assert all(
        s.published_at <= s.available_at <= feed.generated_at for s in feed.stories
    )
    assert len({(s.symbol, s.link, s.title) for s in feed.stories}) == len(feed.stories)
    for symbol in _STOCKS:
        times = [s.published_at for s in feed.stories if s.symbol == symbol]
        assert 1 <= len(times) <= 500 and times == sorted(times, reverse=True)
