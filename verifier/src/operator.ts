/**
 * What an operator should do about each failed check. Admission reports and endpoint flags carry these, so the node
 * (`cusp-node status`) and the provider dashboard can show a reason and a next step, not just "failed".
 */
import type { Check } from "./api/contract";

export const FIX: Record<string, string> = {
  health: "Start the node (`cusp-node start`) and check it reaches the gateway: `cusp-node status` should show connected. Only outbound HTTPS/WebSocket is needed.",
  "offer posted": "Post a price for this model (`cusp-node offer set <model> --in <usd/1M> --out <usd/1M>`).",
  "manifest listed for model": "The weights you serve are not the catalogue's pinned build for this model. Reinstall the model with `cusp-node models add <model>`, which downloads and hash-checks the pinned files.",
  response: "Your engine returned an error or timed out on a normal request. Check the engine log (`cusp-node logs --engine`) and that the model is loaded and not out of memory.",
  "receipt present": "The node did not sign a receipt. Update cusp-node (`cusp-node update`) and check the receipt key exists (`cusp-node keys`).",
  "receipt signature": "The receipt signature does not verify. Update cusp-node (`cusp-node update`); if it persists, the receipt key file is damaged: `cusp-node keys rotate`.",
  "receipt registered signer": "Receipts are signed by a key not registered for your provider. Run `cusp-node login` again to register this node's receipt key.",
  "receipt provider": "The receipt names another provider. Run `cusp-node login` with the wallet that owns this provider.",
  "receipt model": "The receipt names another model than the one requested. Check the model mapping in `cusp-node models list`.",
  "receipt response": "The receipt's response hash does not match the answer that arrived. Check nothing rewrites responses after the engine.",
  "receipt token counts": "The receipt's token counts are malformed. Update cusp-node (`cusp-node update`).",
  "receipt request": "The request your engine saw differs from what the gateway sent: something between the node and the engine is rewriting requests (a proxy, a system prompt, sampling overrides). Remove it.",
  "receipt manifest": "The receipt names a different manifest than the endpoint. Serve exactly one pinned build per endpoint; reinstall with `cusp-node models add`.",
  "response hash of what arrived": "The answer the buyer got differs from the one the node signed. Check nothing rewrites responses after the engine.",
  "reference band": "Answers drift from the reference deployment of the pinned weights. Usual causes: a different quantization than declared, a modified chat template, or sampling defaults the engine applies on its own. Serve the catalogue's build with its own template.",
  "canary band": "Too many test prompts came back outside the reference band (see `reference band`). This is what a different model or a lower-bit build looks like; the pinned build on a supported engine passes.",
  "token parity": "The usage your engine reports is higher than the pinned tokenizer counts. Check the engine uses the model's own tokenizer and chat template, and is not counting padding or system text; buyers are credited the difference.",
  "tool cases answered": "Some requests with tools failed. Enable tool calling in your engine (vLLM `--enable-auto-tool-choice --tool-call-parser <parser>`, llama.cpp `--jinja`).",
  "tool call schema accuracy": "Tool calls came back with arguments that do not match the declared schema. Use the model's own chat template and the right tool-call parser for it.",
  "tools triggered when needed": "The model rarely calls a tool when it should. Check the tool-call parser and the chat template match the model.",
  "no tool calls when not needed": "The model calls tools when it should answer directly. Check the chat template and parser; a forced tool_choice in a proxy would cause this.",
  "trigger agreement with reference": "Tool calling differs from the reference deployment. Use the catalogue's engine settings for this model.",
  "JSON mode": "response_format json_object did not return a JSON object. Enable structured output in your engine or declare json: false for this model.",
  "throughput at declared capacity": "The node could not answer as many requests at once as it declares. Lower the declared capacity (`cusp-node config set capacity <n>`) or add memory for the KV cache.",
};

export const FLAG_FIX: Record<string, string> = {
  usage_inflation: FIX["token parity"]!,
  canary_band: FIX["canary band"]!,
  canary_suspect: "Recent test prompts drift more than usual; checks run ten times as often until this clears. " + FIX["reference band"]!,
  difr_band: "Re-scoring sampled requests on the reference shows the served model differs from the pinned weights (typical of 4-bit quantization or another model). Serve the catalogue's build.",
  difr_suspect: "Re-scored requests sit at the edge of the honest band; more requests are being re-scored until this clears.",
};

/** Checks with the operator's next step attached to each failure. */
export function withFixes<T extends Check>(checks: T[]): (T & { fix?: string })[] {
  return checks.map((c) => (c.ok || !FIX[c.name] ? c : { ...c, fix: FIX[c.name] }));
}

/** One line per failure, for a terminal (`cusp-node status`). */
export function explain(checks: Check[], flags: string[] = []): string[] {
  const lines = withFixes(checks)
    .filter((c) => !c.ok)
    .map((c) => `✗ ${c.name}${c.detail ? ` (${c.detail})` : ""}${c.fix ? `\n    → ${c.fix}` : ""}`);
  for (const f of flags) if (FLAG_FIX[f]) lines.push(`! ${f}\n    → ${FLAG_FIX[f]}`);
  return lines;
}
