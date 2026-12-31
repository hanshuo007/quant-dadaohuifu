"""Local numeric checks and an optional reference inference on the real checkpoint."""

import math
import os
from pathlib import Path

import numpy as np
import pytest

from pipeline import finbert


def test_gelu_uses_gaussian_cdf():
    x = np.linspace(-9, 9, 5000, dtype=np.float32)
    expected = [0.5 * float(v) * (1 + math.erf(v / math.sqrt(2))) for v in x.tolist()]
    assert np.allclose(finbert._gelu(x), expected, atol=1.5e-6, rtol=1.0e-7)


def test_scaled_attention_masks_padding_and_preserves_head_order():
    rng = np.random.default_rng(719)
    q, k, v = (rng.normal(size=(2, 4, 12)).astype(np.float32) for _ in range(3))
    mask = np.array([[True, True, False, False], [True, True, True, True]])
    actual = finbert._attention(q, k, v, mask, heads=3)
    assert actual.shape == q.shape
    for b, n in enumerate([2, 4]):
        for i in range(n):
            for offset in [0, 4, 8]:
                dims = slice(offset, offset + 4)
                weights = np.exp(
                    [np.dot(q[b, i, dims], k[b, j, dims]) / 2 for j in range(n)]
                )
                expected = np.average(v[b, :n, dims], axis=0, weights=weights)
                np.testing.assert_allclose(actual[b, i, dims], expected, atol=1e-6)


def test_softmax_is_stable_and_normalizes_each_row():
    actual = finbert._softmax(
        np.array([[1e4, 1e4, -1e4], [-1e4, 0.0, 1e4]], dtype=np.float32)
    )
    np.testing.assert_allclose(actual, [[0.5, 0.5, 0.0], [0, 0, 1]])


def test_empty_titles_need_no_model_and_missing_weights_fail(tmp_path):
    assert finbert.predict(tmp_path, []) == []
    with pytest.raises(FileNotFoundError):
        finbert.predict(tmp_path, ["业绩增长"])


def test_model_card_probabilities_and_batch_order():
    root = Path(
        os.getenv(
            "FINBERT_MODEL_PATH", str(Path(__file__).resolve().parents[2] / "finbert")
        )
    )
    path = root / "model.safetensors" if root.is_dir() else root
    if not path.is_file():
        pytest.skip(
            "Set FINBERT_MODEL_PATH to the verified checkpoint to run reference inference"
        )
    # Published reference https://huggingface.co/yiyanghkust/finbert-tone-chinese
    sample = "此外宁德时代上半年实现出口约2GWh，同比增加200%+。"
    rows = finbert.predict(
        path,
        [
            "营业利润下滑。",
            sample,
            "这是一条用于测试分批排序与填充遮罩的较长标题。" * 3,
            sample,
        ],
    )
    assert np.asarray(rows).shape == (4, 3)
    np.testing.assert_allclose(np.sum(rows, axis=1), 1.0, atol=2e-7)
    np.testing.assert_allclose(
        rows[1], [0.0007030127, 0.99893397, 0.0003630164], atol=1e-5
    )
    np.testing.assert_allclose(rows[3], rows[1], atol=1e-7)
