"""The reference re-scoring service, run next to a vLLM reference on the GPU class being calibrated.

    uv run --extra vllm python -m cusp_difr.server --model /models/qwen3-8b --port 8765 [--top-k 64]

For a GGUF build (the Mac / llama.cpp class) the reference is the pinned file itself on llama.cpp, with full logits:

    uv run --extra llamacpp python -m cusp_difr.server --engine llamacpp --model Qwen3-8B-Q4_K_M.gguf --port 8765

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
import threading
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


class LlamaCppReference:
    """The pinned GGUF on llama.cpp (Metal on Apple silicon): one forward pass over prompt + output, full logit rows."""

    def __init__(self, model: str, manifest_root: str | None, n_ctx: int) -> None:
        import llama_cpp

        self.llm = llama_cpp.Llama(model_path=model, n_ctx=n_ctx, n_gpu_layers=-1, logits_all=True, verbose=False, seed=0)
        self.lock = threading.Lock()  # llama.cpp contexts are not thread-safe
        self.info = {
            "engine": "llama.cpp",
            "engineVersion": f"llama-cpp-python {llama_cpp.__version__}",
            "device": "metal" if llama_cpp.llama_supports_gpu_offload() else "cpu",
            "dtype": "gguf",
            "topK": None,
            "model": model.rsplit("/", 1)[-1],
            "manifestRoot": manifest_root,
        }

    def score(self, items: list[Item]) -> list[dict]:
        out = []
        for it in items:
            if not it.output_token_ids:
                out.append({"margins": [], "exact": [], "probs": []})
                continue
            toks = it.prompt_token_ids + it.output_token_ids
            n = len(it.prompt_token_ids)
            with self.lock:
                self.llm.reset()
                self.llm.eval(toks)
                # Row i predicts token i + 1: the rows predicting the output are n - 1 .. n + J - 2.
                rows = torch.from_numpy(self.llm.scores[n - 1 : n - 1 + len(it.output_token_ids)].copy())
            s = token_stats(rows, it.output_token_ids, it.temperature, it.top_k, it.top_p, it.seed)
            out.append({"margins": [m if math.isfinite(m) else None for m in s.margins], "exact": s.exact, "probs": s.probs})
        return out


def serve(ref: Reference | LlamaCppReference, host: str, port: int) -> None:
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
    a.add_argument("--engine", choices=["vllm", "llamacpp"], default="vllm")
    a.add_argument("--n-ctx", type=int, default=4096)
    o = a.parse_args()
    ref = LlamaCppReference(o.model, o.manifest_root, o.n_ctx) if o.engine == "llamacpp" else Reference(o.model, o.top_k, o.dtype, o.manifest_root)
    serve(ref, o.host, o.port)


if __name__ == "__main__":
    main()
