"""Token-DiFR statistics on synthetic logits: no model needed.

A "provider" samples from logits with vLLM's seeded Gumbel-max; the reference re-scores. Matched weights give zero
margins, numerical noise gives small ones, and a perturbed ("quantized") or unrelated ("substituted") model gives
clearly larger ones.
"""

import math

import torch

from cusp_difr.core import apply_top_k_top_p, dense_from_top_logprobs, sample_like_vllm, token_stats

V, J = 512, 200


def base_logits(seed: int = 0) -> torch.Tensor:
    g = torch.Generator().manual_seed(seed)
    return torch.randn((J, V), generator=g) * 3.0


def mean_clipped(margins: list[float], clip: float = 10.0) -> float:
    return sum(min(m, clip) for m in margins) / len(margins)


def test_matched_weights_score_zero():
    ref = base_logits()
    out = sample_like_vllm(ref, 0.7, None, None, seed=1234)
    s = token_stats(ref, out, 0.7, None, None, 1234)
    assert all(m == 0.0 for m in s.margins)
    assert all(s.exact)


def test_quantization_noise_separates_from_hardware_noise():
    ref = base_logits()
    g = torch.Generator().manual_seed(7)
    honest = ref + torch.randn((J, V), generator=g) * 0.01  # another GPU's numerics
    quant = ref + torch.randn((J, V), generator=g) * 0.6  # 4-bit-like error
    sub = base_logits(99)  # another model
    scores = {}
    for name, logits in {"honest": honest, "quant": quant, "sub": sub}.items():
        out = sample_like_vllm(logits, 0.7, None, 0.95, seed=42)
        scores[name] = mean_clipped(token_stats(ref, out, 0.7, None, 0.95, 42).margins)
    assert scores["honest"] < 0.01
    assert scores["quant"] > 10 * max(scores["honest"], 1e-3)
    assert scores["sub"] > scores["quant"]


def test_wrong_seed_is_not_hidden():
    ref = base_logits()
    out = sample_like_vllm(ref, 1.0, None, None, seed=1)
    assert mean_clipped(token_stats(ref, out, 1.0, None, None, 2).margins) > 0.5


def test_greedy_margin_is_logit_gap():
    ref = base_logits()
    out = ref.argmax(dim=-1).tolist()
    assert all(m == 0.0 for m in token_stats(ref, out, 0.0, None, None, None).margins)
    second = ref.topk(2, dim=-1)
    out2 = second.indices[:, 1].tolist()
    s = token_stats(ref, out2, 0.0, None, None, None)
    gap = (second.values[:, 0] - second.values[:, 1]).tolist()
    assert all(abs(a - b) < 1e-5 for a, b in zip(s.margins, gap))
    assert not any(s.exact)


def test_filtered_gold_is_infinite():
    ref = base_logits()
    worst = ref.argmin(dim=-1).tolist()
    s = token_stats(ref, worst, 0.7, 5, None, 3)
    assert all(math.isinf(m) for m in s.margins)


def test_top_k_top_p_masks_match_definition():
    x = torch.tensor([[1.0, 4.0, 2.0, 3.0]])
    assert torch.isinf(apply_top_k_top_p(x.clone(), 2, None)[0, [0, 2]]).all()
    p = apply_top_k_top_p(x.clone(), None, 0.6)
    assert torch.isfinite(p[0, 1]) and torch.isinf(p[0, 0])


def test_sparse_top_logprobs_rows():
    d = dense_from_top_logprobs([{3: -0.1, 5: -2.0}, None], 8, torch.device("cpu"))
    assert d[0, 3] == -0.1 and torch.isinf(d[0, 0]) and torch.isinf(d[1]).all()
