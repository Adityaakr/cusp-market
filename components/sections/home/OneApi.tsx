/**
 * One API (anchor #how-it-works): the SDK you already use with one changed URL, beside the response it returns, with the cusp
 * object that names the provider, tier, cost and signed receipt. Under them, the four things CUSP does per request,
 * set as split times S1 to S4. Copy follows docs/spec.md section 1 and the docs' response table.
 */
import { CodeWindow, type CodeSample } from "@/components/ui/code/CodeWindow";
import { snippets } from "@/components/sections/agents/snippets";
import { features } from "@/components/sections/story/content";
import { apiBase, sectionIds } from "@/lib/site";
import { SectionHead } from "./SectionHead";
import shell from "./shell.module.css";
import styles from "./OneApi.module.css";

const captions: Record<string, { label: string; caption: string }> = {
  openai: { label: "JavaScript", caption: "The SDK you already use: change the base URL and the key. Routing rules go in provider." },
  python: { label: "Python", caption: "The same request from Python: a drop-in, so only the base URL and the key change." },
  curl: { label: "curl", caption: "Plain HTTP. The provider object is optional; without it CUSP routes by score." },
  "agent-kit": { label: "Agent Kit", caption: "A Solana Agent Kit plugin: the agent signs in with its wallet and checks every receipt." },
  mcp: { label: "MCP", caption: "Add CUSP to Claude Code or any MCP client as five tools. Runs from a clone of the repo." },
};

const python = `from openai import OpenAI
import os

cusp = OpenAI(base_url="${apiBase}/v1", api_key=os.environ["CUSP_API_KEY"])
res = cusp.chat.completions.create(
    model="openai/gpt-oss-20b",
    messages=[{"role": "user", "content": "Summarise this ticket"}],
    extra_body={"provider": {"sort": "price", "min_tier": "signed"}},
)
meta = res.model_extra["cusp"]  # provider, tier, cost and the signed receipt
print(meta["provider"], meta["tier"], meta["receipt"])`;

const samples: CodeSample[] = ["openai", "python", "curl", "agent-kit", "mcp"].flatMap((id) => {
  if (id === "python") return [{ id, label: "Python", lang: "py", code: python, caption: captions.python!.caption }];
  const s = snippets.find((x) => x.id === id);
  return s ? [{ id, label: captions[id]!.label, lang: s.lang, code: s.code, caption: captions[id]!.caption }] : [];
});

/** The response's shape, as the docs table lists it; ids and signatures shortened. */
const response = `{
  "model": "openai/gpt-oss-20b",
  "choices": [{ "message": { "role": "assistant", "content": "Ticket 4812: refund approved…" } }],
  "usage": { "prompt_tokens": 18, "completion_tokens": 64 },
  "cusp": {
    "requestId": "01JG7K2W9QH4…",
    "provider": "9YUs…TyFz",
    "model": "openai/gpt-oss-20b",
    "manifestRoot": "b3f1…9a0c",
    "tier": "signed",
    "costMicro": 14,
    "receipt": { "v": 1, "engine": "workers-ai", "quantization": "mxfp4", "ttftMs": 277 },
    "countersignature": { "billedMicro": "14", "signer": "gateway" }
  }
}`;

export function OneApi() {
  return (
    <section className={`${shell.section} ${shell.band}`} id={sectionIds.howItWorks} aria-labelledby="one-api-title">
      <div className={shell.container}>
        <SectionHead
          id="one-api-title"
          split="S02"
          label="One API"
          title="Keep your SDK. Change one URL."
          lede="Every request is routed to a provider that fits your rules, answered with a receipt signed by the node that served it, and paid per token in USDC."
        />
        <div className={styles.grid}>
          <CodeWindow samples={samples} title="Send a request" />
          <div className={styles.response}>
            <CodeWindow samples={[{ id: "res", label: "Response", lang: "json", code: response }]} title="Response, with the cusp object" lineNumbers={false} />
            <ul className={styles.callouts}>
              <li>
                <code>provider</code> the node that answered, by its key on Solana
              </li>
              <li>
                <code>tier</code> what this answer proves, and what it does not
              </li>
              <li>
                <code>receipt</code> signed by that node; check it in your own code
              </li>
            </ul>
          </div>
        </div>
        <ol className={styles.splits}>
          {features.cards.map((c, i) => (
            <li key={c.title}>
              <span className={styles.splitNo}>S{i + 1}</span>
              <h3 className={styles.splitTitle}>{c.title}</h3>
              <p className={styles.splitText}>{c.text}</p>
              <p className={styles.splitNote}>{c.note}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
