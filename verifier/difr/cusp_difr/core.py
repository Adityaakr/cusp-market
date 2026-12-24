"""Token-DiFR per-token statistics.

Adapted from the reference implementation of "DiFR: Inference Verification Despite Nondeterminism"
(Karvonen et al., 2025, https://github.com/adamkarvonen/difr, MIT licence), `difr/token_difr_vllm.py`.

For each generated position the reference produces logits for the provider's prefix (teacher forcing). vLLM samples
with Gumbel-max: probs / E, E ~ Exp(1) drawn from a per-request torch.Generator seeded with the request's seed, one
vocabulary-sized draw per step. Re-drawing the same noise, the statistic is

    margin = max_v (logit_v + T * G_v) - (logit_gold + T * G_gold),   G = -log E,

over the tokens that survive top-k/top-p filtering of logits / T. An honest provider on matched weights gives margins
near 0 (only numerical noise moves the argmax); quantized or substituted weights push them up. At temperature 0 the
noise term vanishes and the margin is the plain logit gap to the argmax.

The noise must be drawn on the same device type as the provider's (CUDA and CPU generators differ for a seed).
"""

from __future__ import annotations

from dataclasses import dataclass

import torch


@dataclass
class Item:
    prompt_token_ids: list[int]
    output_token_ids: list[int]
    temperature: float
    top_k: int | None
    top_p: float | None
    seed: int | None


@dataclass
class TokenStats:
    margins: list[float]  # +inf when the gold token was filtered out or outside the reference's returned top-k
    exact: list[bool]  # gold == the reference's Gumbel-max (or greedy) choice
    probs: list[float]  # reference probability of the gold token after temperature and filtering


def apply_top_k_top_p(logits: torch.Tensor, k: int | None, p: float | None) -> torch.Tensor:
    """vLLM's top-k / top-p masking (topk_topp_sampler.py) for a [J, V] tensor, k and p shared by all rows."""
    if (k is None or k <= 0 or k >= logits.shape[1]) and (p is None or p >= 1.0):
        return logits
    logits_sort, logits_idx = logits.sort(dim=-1, descending=False)
    if k is not None and 0 < k < logits.shape[1]:
        kth = logits_sort[:, logits_sort.size(1) - k].unsqueeze(1)
        logits_sort = logits_sort.masked_fill(logits_sort < kth, float("-inf"))
    if p is not None and p < 1.0:
        probs_sum = logits_sort.softmax(dim=-1).cumsum(dim=-1)
        mask = probs_sum <= 1 - p
        mask[:, -1] = False
        logits_sort = logits_sort.masked_fill(mask, float("-inf"))
    return logits_sort.scatter(dim=-1, index=logits_idx, src=logits_sort)


def draw_exponentials(rows: int, vocab: int, seed: int, device: torch.device) -> torch.Tensor:
    """The noise vLLM's sampler draws for a seeded request: one Exp(1) row of vocabulary size per decoding step."""
    g = torch.Generator(device=device)
    g.manual_seed(seed)
    out = torch.empty((rows, vocab), device=device, dtype=torch.float32)
    for j in range(rows):
        out[j].exponential_(generator=g)
    return out


def token_stats(logits: torch.Tensor, gold: list[int], temperature: float, top_k: int | None, top_p: float | None, seed: int | None) -> TokenStats:
    """logits: [J, V] reference logits (or logprobs; -inf outside a returned top-k) predicting each gold token."""
    logits = logits.float()
    J, V = logits.shape
    gold_t = torch.as_tensor(gold, device=logits.device, dtype=torch.long)
    rows = torch.arange(J, device=logits.device)
    greedy = temperature <= 0.0 or seed is None
    scaled = logits / max(temperature, 1e-8) if temperature > 0.0 else logits
    filtered = apply_top_k_top_p(scaled.clone(), top_k, top_p)
    masked = ~torch.isfinite(filtered)
    if greedy:
        noised = logits.masked_fill(masked, float("-inf"))
        if temperature <= 0.0:
            probs = torch.zeros_like(logits)
            probs[rows, logits.argmax(dim=-1)] = 1.0
        else:
            probs = filtered.softmax(dim=-1)
    else:
        e = draw_exponentials(J, V, int(seed), logits.device)  # type: ignore[arg-type]
        noised = (logits - torch.log(e) * temperature).masked_fill(masked, float("-inf"))
        probs = filtered.softmax(dim=-1)
    top = noised.max(dim=-1)
    gold_vals = noised[rows, gold_t]
    margins = (top.values - gold_vals).nan_to_num(nan=float("inf"), posinf=float("inf"))
    margins = torch.where(torch.isfinite(gold_vals), margins, torch.full_like(margins, float("inf")))
    return TokenStats(
        margins=[float(x) for x in margins.tolist()],
        exact=[bool(x) for x in (top.indices == gold_t).tolist()],
        probs=[float(x) for x in probs[rows, gold_t].tolist()],
    )


def dense_from_top_logprobs(rows: list[dict[int, float] | None], vocab: int, device: torch.device) -> torch.Tensor:
    """vLLM prompt_logprobs rows (token id -> raw logit or logprob) to a dense [J, V] tensor, -inf elsewhere."""
    out = torch.full((len(rows), vocab), float("-inf"), device=device)
    for j, row in enumerate(rows):
        if row:
            ids = torch.tensor(list(row.keys()), device=device, dtype=torch.long)
            out[j].scatter_(0, ids, torch.tensor(list(row.values()), device=device))
    return out


def sample_like_vllm(logits: torch.Tensor, temperature: float, top_k: int | None, top_p: float | None, seed: int) -> list[int]:
    """What a seeded vLLM sampler picks from these logits, step by step (for tests and simulated providers)."""
    J, V = logits.shape
    filtered = apply_top_k_top_p((logits.float() / max(temperature, 1e-8)).clone(), top_k, top_p)
    probs = filtered.softmax(dim=-1)
    e = draw_exponentials(J, V, seed, logits.device)
    return [int(x) for x in (probs / e).argmax(dim=-1).tolist()]
