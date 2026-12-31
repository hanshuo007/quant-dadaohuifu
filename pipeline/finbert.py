"""CPU inference for yiyanghkust/finbert-tone-chinese using local safetensors only.

The caller verifies the downloaded checkpoint. No model-supplied code is loaded.
"""

from __future__ import annotations

import json
from functools import lru_cache
from math import sqrt
from pathlib import Path
from typing import cast

import numpy as np
from numpy.typing import NDArray
from safetensors.numpy import load_file
from tokenizers.implementations.bert_wordpiece import BertWordPieceTokenizer

Float = NDArray[np.float32]
Weights = dict[str, Float]
_LABELS = ["neutral", "positive", "negative"]
_MAX_LENGTH = 512
_HEADS = 12
_LAYERS = 12
_BATCH = 16


def _gelu(x: Float) -> Float:
    """x Φ(x) with the vectorized Abramowitz–Stegun 7.1.26 erf approximation."""
    z = np.abs(x) * np.float32(1 / sqrt(2))
    t = 1.0 / (1.0 + 0.3275911 * z)
    poly = (
        (((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t
        + 0.254829592
    ) * t
    tail = 0.5 * poly * np.exp(-z * z)
    return x * np.where(x >= 0, 1 - tail, tail)


def _softmax(logits: Float) -> Float:
    numerators = np.exp(logits - logits.max(axis=-1, keepdims=True))
    return numerators / numerators.sum(axis=-1, keepdims=True)


def _attention(
    q: Float, k: Float, v: Float, mask: NDArray[np.bool_], heads: int
) -> Float:
    batch, queries, hidden = q.shape
    depth = hidden // heads

    def split(x: Float) -> Float:
        return x.reshape(batch, -1, heads, depth).transpose(0, 2, 1, 3)

    scores = split(q) @ split(k).swapaxes(-1, -2)
    scores /= sqrt(depth)
    scores = np.where(mask[:, None, None, :], scores, -np.inf)
    result = _softmax(scores) @ split(v)
    return cast(Float, result.transpose(0, 2, 1, 3).reshape(batch, queries, hidden))


def _linear(x: Float, w: Weights, prefix: str) -> Float:
    # Flatten the token axes to use a single large matrix multiply per projection.
    result = x.reshape(-1, x.shape[-1]) @ w[prefix + ".weight"].T
    result += w[prefix + ".bias"]
    return cast(Float, result.reshape(*x.shape[:-1], -1))


def _norm(x: Float, w: Weights, prefix: str) -> Float:
    centered = x - x.mean(axis=-1, keepdims=True)
    variance = np.mean(centered * centered, axis=-1, keepdims=True)
    normalized = centered / np.sqrt(variance + 1e-12)
    return cast(Float, normalized * w[prefix + ".weight"] + w[prefix + ".bias"])


def _forward(ids: NDArray[np.int64], mask: NDArray[np.bool_], w: Weights) -> Float:
    x = w["bert.embeddings.word_embeddings.weight"][ids]
    x += w["bert.embeddings.token_type_embeddings.weight"][0]
    x += w["bert.embeddings.position_embeddings.weight"][: ids.shape[1]]
    x = _norm(x, w, "bert.embeddings.LayerNorm")
    for i in range(_LAYERS):
        prefix = f"bert.encoder.layer.{i}."
        attention = prefix + "attention."
        # The classifier reads only [CLS]. In the final layer all keys and
        # values still matter, but only the first query needs an output.
        residual = x[:, :1] if i == _LAYERS - 1 else x
        ctx = _attention(
            _linear(residual, w, attention + "self.query"),
            _linear(x, w, attention + "self.key"),
            _linear(x, w, attention + "self.value"),
            mask,
            _HEADS,
        )
        x = _norm(
            residual + _linear(ctx, w, attention + "output.dense"),
            w,
            attention + "output.LayerNorm",
        )
        hidden = _gelu(_linear(x, w, prefix + "intermediate.dense"))
        x = _norm(
            x + _linear(hidden, w, prefix + "output.dense"),
            w,
            prefix + "output.LayerNorm",
        )
    pooled = np.tanh(_linear(x[:, 0], w, "bert.pooler.dense"))
    return _softmax(_linear(pooled, w, "classifier"))


@lru_cache(maxsize=1)
def _load(path: Path, _modified: int) -> tuple[Weights, BertWordPieceTokenizer]:
    config = json.loads(path.with_name("config.json").read_text(encoding="utf-8-sig"))
    expected = {
        "model_type": "bert",
        "hidden_act": "gelu",
        "num_attention_heads": _HEADS,
        "num_hidden_layers": _LAYERS,
        "hidden_size": 768,
        "intermediate_size": 3072,
        "max_position_embeddings": _MAX_LENGTH,
        "vocab_size": 21128,
        "layer_norm_eps": 1e-12,
        "pad_token_id": 0,
        "position_embedding_type": "absolute",
    }
    if any(config.get(field) != val for field, val in expected.items()):
        raise ValueError("Expected the Chinese FinBERT base model configuration")
    labels = config.get("id2label", {})
    if [str(labels.get(str(i))).lower() for i in range(3)] != _LABELS:
        raise ValueError("Unexpected FinBERT sentiment label order")
    # Several vocabulary entries are Unicode line separators. Only physical
    # lines delimit WordPiece IDs, so str.splitlines() would shift the mapping.
    with path.with_name("vocab.txt").open(encoding="utf-8-sig") as lines:
        vocab = {line.rstrip("\n"): i for i, line in enumerate(lines)}
    if (
        len(vocab) != config["vocab_size"]
        or vocab.get("[PAD]") != 0
        or vocab.get("中") != 704
        or max(vocab.values()) >= config["vocab_size"]
    ):
        raise ValueError("Incompatible Chinese WordPiece vocabulary")
    tokenizer = BertWordPieceTokenizer(vocab, lowercase=False)
    tokenizer.enable_truncation(max_length=_MAX_LENGTH)
    weights = cast(Weights, load_file(str(path)))
    if any(v.dtype != np.float32 for v in weights.values()) or weights[
        "classifier.weight"
    ].shape != (3, 768):
        raise ValueError("Expected a float32 three-class FinBERT checkpoint")
    return weights, tokenizer


def predict(model_path: Path, titles: list[str]) -> list[list[float]]:
    """Return neutral, positive and negative probabilities in input order."""
    if not titles:
        return []
    if any(not isinstance(s, str) or not s.strip() for s in titles):
        raise ValueError("Each headline must contain text")
    path = model_path / "model.safetensors" if model_path.is_dir() else model_path
    if path.suffix != ".safetensors":
        raise ValueError("Only safetensors checkpoints are supported")
    weights, tokenizer = _load(path.resolve(), path.stat().st_mtime_ns)
    encoded = [tokenizer.encode(title).ids for title in titles]
    order = sorted(range(len(encoded)), key=lambda i: len(encoded[i]))
    scores = np.empty((len(titles), 3), dtype=np.float32)
    for start in range(0, len(order), _BATCH):
        batch = order[start : start + _BATCH]
        width = len(encoded[batch[-1]])
        ids = np.zeros((len(batch), width), dtype=np.int64)
        mask = np.zeros_like(ids, dtype=np.bool_)
        for row, index in enumerate(batch):
            sequence = encoded[index]
            ids[row, : len(sequence)] = sequence
            mask[row, : len(sequence)] = True
        scores[batch] = _forward(ids, mask, weights)
    if not np.isfinite(scores).all():
        raise ValueError("Non-finite FinBERT output")
    return scores.tolist()
