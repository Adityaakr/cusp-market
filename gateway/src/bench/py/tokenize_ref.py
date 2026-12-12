"""Reference token ids from the Rust `tokenizers` library, and reference chat-template renders from Jinja2.

    python -I tokenize_ref.py JOB.json   ->  prints {"ids": [[...], ...], "rendered": ["...", ...]}

JOB.json: {"tokenizer": "<tokenizer.json path>", "inputs": ["text", ...],
           "template": "<jinja source>" | null, "chats": [[{"role": ..., "content": ...}, ...], ...], "specials": {...}}
Special tokens are not added, matching the gateway's `encode(text, { add_special_tokens: false })`. Templates render
the way Hugging Face transformers renders them: a sandboxed Jinja2 environment with trim_blocks, lstrip_blocks and
loop controls, `tojson` that keeps non-ASCII, and `raise_exception` / `strftime_now` globals.
"""
import json
import sys
from datetime import datetime

from tokenizers import Tokenizer


def render_all(template: str, chats: list, specials: dict) -> list:
    import jinja2
    import jinja2.ext
    import jinja2.nodes
    from jinja2.ext import loopcontrols
    from jinja2.sandbox import ImmutableSandboxedEnvironment

    def raise_exception(message):
        raise jinja2.exceptions.TemplateError(message)

    def tojson(x, ensure_ascii=False, indent=None, separators=None, sort_keys=False):
        return json.dumps(x, ensure_ascii=ensure_ascii, indent=indent, separators=separators, sort_keys=sort_keys)

    class AssistantTracker(jinja2.ext.Extension):
        # transformers' {% generation %} ... {% endgeneration %}: marks assistant spans, renders its body as is.
        tags = {"generation"}

        def parse(self, parser):
            lineno = next(parser.stream).lineno
            body = parser.parse_statements(["name:endgeneration"], drop_needle=True)
            return jinja2.nodes.CallBlock(self.call_method("_render"), [], [], body).set_lineno(lineno)

        def _render(self, caller):
            return caller()

    env = ImmutableSandboxedEnvironment(trim_blocks=True, lstrip_blocks=True, extensions=[AssistantTracker, loopcontrols])
    env.filters["tojson"] = tojson
    env.globals["raise_exception"] = raise_exception
    env.globals["strftime_now"] = lambda fmt: datetime.now().strftime(fmt)
    compiled = env.from_string(template)
    out = []
    for chat in chats:
        try:
            out.append(compiled.render(messages=chat, add_generation_prompt=True, **specials))
        except Exception as e:  # report, do not abort the whole job
            out.append({"error": f"{type(e).__name__}: {e}"})
    return out


def main() -> None:
    job = json.load(open(sys.argv[1], encoding="utf-8"))
    tok = Tokenizer.from_file(job["tokenizer"])
    ids = [tok.encode(t, add_special_tokens=False).ids for t in job["inputs"]]
    rendered = render_all(job["template"], job.get("chats", []), job.get("specials", {})) if job.get("template") else []
    print(json.dumps({"ids": ids, "rendered": rendered}))


if __name__ == "__main__":
    main()
