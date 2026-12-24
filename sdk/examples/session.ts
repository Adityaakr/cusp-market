/**
 * Session mode: pay from your own leg-1 payment channel, signing each voucher only after checking the previous
 * receipt. Needs a channel opened with your session key as authorized_signer (CUSP_CHANNEL) and the key's seed file
 * (CUSP_SESSION_KEY, a Solana keypair JSON).
 */
import { readFileSync } from "node:fs";

import { seedFromSecretKey } from "../src/receipt-v1";
import { CuspSession } from "../src/session";

const sessionKey = seedFromSecretKey(JSON.parse(readFileSync(process.env.CUSP_SESSION_KEY!, "utf8")) as number[]);
const session = new CuspSession({ baseUrl: process.env.CUSP_API_URL, channel: process.env.CUSP_CHANNEL!, sessionKey, maxPerRequestMicro: 50_000n });
for (const q of ["Name a prime.", "Name another."]) {
  const r = await session.chat({ model: process.env.CUSP_MODEL ?? "openai/gpt-oss-20b", messages: [{ role: "user", content: q }], max_tokens: 64 });
  console.log(r.completion.choices[0]?.message.content, "→ accepted", (await session.current()).acceptedMicro, "micro-USDC");
}
