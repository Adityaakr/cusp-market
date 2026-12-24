/** What the rules builder hands over: the same rules as JSON, as the calls that set them, and as a line for the agent. */
import { base } from "@/components/developers/samples";
import type { CodeSample } from "@/components/ui/code/CodeWindow";
import type { KeyRules } from "@/lib/cusp/api-types";
import { fromMicroText, priceLimitText, setRules } from "@/lib/cusp/key-rules";

/** The rules in the words an agent is given; the gateway enforces them either way. */
export function agentLine(r: KeyRules): string {
  const parts = [
    r.daily_cap_micro ? `at most ${fromMicroText(r.daily_cap_micro)} USDC a day` : "",
    r.total_cap_micro ? `at most ${fromMicroText(r.total_cap_micro)} USDC in total` : "",
    r.allowed_models?.length ? `only these models: ${r.allowed_models.join(", ")}` : "",
    r.max_price ? `at most ${priceLimitText(r.max_price)} per 1M tokens` : "",
    r.backup_model ? `${r.backup_model} as the backup when a model is offline or too expensive` : "",
  ].filter(Boolean);
  const rules = parts.length ? ` My CUSP key allows ${parts.join("; ")}.` : "";
  return `Use the cusp tools.${rules} Call cusp_account to read the key's rules and what is left before you spend, and tell me when a request is refused.`;
}

export function rulesSamples(r: KeyRules): CodeSample[] {
  const set = setRules(r);
  const json = JSON.stringify(set, null, 2);
  const call = (method: "POST" | "PATCH", path: string, body: object) =>
    [`curl -s -X ${method} ${base}/keys${path} \\`, `  -H "Authorization: Bearer $CUSP_SESSION" \\`, `  -H "content-type: application/json" \\`, `  -d '${JSON.stringify(body, null, 2)}'`].join("\n");
  return [
    { id: "rules", label: "Rules", lang: "json", caption: "Money is in micro-USDC: 500000 is 0.50 USDC. A price is USDC per 1M tokens, fees included.", code: json },
    { id: "create", label: "New key", lang: "sh", caption: "CUSP_SESSION is the wallet session from signing in. A key cannot make keys or change its own rules.", code: call("POST", "", { name: "my-agent", ...set }) },
    { id: "change", label: "Change a key", lang: "sh", caption: "Put your key's prefix in the path. A rule you leave out stays; null removes it. Changes apply within 30 seconds.", code: call("PATCH", "/<key prefix>", set) },
    { id: "agent", label: "Agent prompt", lang: "text", caption: "The gateway enforces the rules whatever the agent does. This line tells it what to expect.", code: agentLine(r) },
  ];
}
