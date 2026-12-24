// Pay for one answer from the open market and check which model served it. CUSP_API_KEY from examples/signin.ts.
import { CuspApi } from "../src/api";

const cusp = new CuspApi({ apiKey: process.env.CUSP_API_KEY, baseUrl: process.env.CUSP_API_URL });
const model = process.env.CUSP_MODEL ?? "openai/gpt-oss-20b";
const r = await cusp.chatStream({ model, messages: [{ role: "user", content: "Name one prime number." }], max_tokens: 64 }, (c) => process.stdout.write(String(c.choices?.[0]?.delta?.content ?? "")));
console.log(`\nprovider ${r.cusp?.provider}  manifest ${r.cusp?.manifestRoot.slice(0, 12)}…  tier ${r.cusp?.tier}  cost ${r.cusp?.costMicro} micro-USDC`);
for (const c of r.check.checks) console.log(`${c.ok ? "ok  " : "FAIL"} ${c.name}${c.detail ? `  ${c.detail}` : ""}`);
process.exit(r.check.ok ? 0 : 1);
