"""The reference re-scoring service, run next to a vLLM reference on the GPU class being calibrated.

    uv run --extra vllm python -m cusp_difr.server --model /models/qwen3-8b --port 8765 [--top-k 64]

POST /score
  {"items": [{"prompt_token_ids": [...], "output_token_ids": [...], "temperature": 0.7, "top_k": null,
              "top_p": null, "seed": 123}]}
  -> {"engine": {...}, "items": [{"margins": [...], "exact": [...], "probs": [...]}]}

Token ids come from the verifier, which renders prompts with the model's pinned chat template. The model path must
hold the manifest's pinned weights; the verifier checks the manifest root the service reports in GET /health.
Margins of +inf (gold outside the returned top-k) are sent as null.
"""

from __future__ import annotations

import argparse
import json
import math
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import torch

from .core import Item, dense_from_top_logprobs, token_stats


class Reference:
    def __init__(self, model: str, top_k: int, dtype: str, manifest_root: str | None) -> None:
        from vllm import LLM, SamplingParams  # imported here so the tests run without vLLM

        import vllm

        self.llm = LLM(model=model, dtype=dtype, enforce_eager=True, gpu_memory_utilization=0.8, logprobs_mode="raw_logits", max_logprobs=top_k)
        self.vocab = len(self.llm.get_tokenizer())
        self.params = SamplingParams(prompt_logprobs=top_k, max_tokens=1, logprobs=0, detokenize=False)
        self.info = {
            "engine": "vllm",
            "engineVersion": vllm.__version__,
            "device": torch.cuda.get_device_name(0) if torch.cuda.is_available() else "cpu",
            "dtype": dtype,
            "topK": top_k,
            "model": model,
            "manifestRoot": manifest_root,
        }

    def score(self, items: list[Item]) -> list[dict]:
        prompts = [{"prompt_token_ids": it.prompt_token_ids + it.output_token_ids} for it in items]
        results = self.llm.generate(prompts, sampling_params=self.params)  # type: ignore[arg-type]
        out = []
        device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
        for it, res in zip(items, results):
            if not it.output_token_ids:
                out.append({"margins": [], "exact": [], "probs": []})
                continue
            n = len(it.prompt_token_ids)
            rows = [{int(k): float(v.logprob) for k, v in r.items()} if r else None for r in res.prompt_logprobs[n : n + len(it.output_token_ids)]]
            logits = dense_from_top_logprobs(rows, self.vocab, device)
            s = token_stats(logits, it.output_token_ids, it.temperature, it.top_k, it.top_p, it.seed)
            out.append({"margins": [m if math.isfinite(m) else None for m in s.margins], "exact": s.exact, "probs": s.probs})
        return out


def serve(ref: Reference, host: str, port: int) -> None:
    class H(BaseHTTPRequestHandler):
        def _send(self, code: int, body: dict) -> None:
            data = json.dumps(body).encode()
            self.send_response(code)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self) -> None:  # noqa: N802
            if self.path == "/health":
                self._send(200, {"ok": True, "engine": ref.info})
            else:
                self._send(404, {"error": "not found"})

        def do_POST(self) -> None:  # noqa: N802
            if self.path != "/score":
                return self._send(404, {"error": "not found"})
            try:
                body = json.loads(self.rfile.read(int(self.headers.get("content-length", "0"))))
                items = [Item(x["prompt_token_ids"], x["output_token_ids"], float(x.get("temperature") or 0.0), x.get("top_k"), x.get("top_p"), x.get("seed")) for x in body["items"]]
            except (KeyError, TypeError, ValueError) as e:
                return self._send(400, {"error": f"bad request: {e}"})
            self._send(200, {"engine": ref.info, "items": ref.score(items)})

        def log_message(self, fmt: str, *args) -> None:  # quiet
            pass

    ThreadingHTTPServer((host, port), H).serve_forever()


def main() -> None:
    a = argparse.ArgumentParser()
    a.add_argument("--model", required=True)
    a.add_argument("--manifest-root", default=None)
    a.add_argument("--host", default="127.0.0.1")
    a.add_argument("--port", type=int, default=8765)
    a.add_argument("--top-k", type=int, default=64)
    a.add_argument("--dtype", default="bfloat16")
    o = a.parse_args()
    serve(Reference(o.model, o.top_k, o.dtype, o.manifest_root), o.host, o.port)


if __name__ == "__main__":
    main()
