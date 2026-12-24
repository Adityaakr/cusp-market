/**
 * STUB MODEL. A deterministic text generator that stands in for a language model in local runs. It is not a
 * language model and its output is meaningless word salad, labeled "[stub]". What it does model faithfully is the
 * property CUSP's verification relies on: the output is a deterministic function of the weights and the request,
 * so a verifier holding the reference weights can recompute it, and a node running different weights is caught.
 */
import { canonicalJson, sha256Hex } from "@cusp/sdk";

export const STUB_LABEL = "[stub]";

/** The registry's reference weights hash for a stub model with this label. */
export function stubWeightsHash(label: string): string {
  return sha256Hex(`cusp-stub-weights:${label}`);
}

const VOCAB = (
  "forward market inference block claim token provider buyer escrow bond auction clearing price uniform sealed " +
  "commit reveal advance release voucher channel receipt delivery window throughput latency uptime score curve " +
  "result order board slash penalty refund model weights attest verify spot check route gateway agent request " +
  "response stream batch settle solana program account ledger slot epoch validator signature hash proof " +
  "capacity demand supply discount spot reserve month quantity minute second fee developer funding release " +
  "open marketplace identity reputation payment usage meter record track measure compare reference output"
).split(" ");

/** A crude tokenizer shared by the stub and the meter: whitespace-separated words. */
export function countTokens(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

export interface StubMessage {
  role: string;
  content: string;
}

/** Prompt tokens with a per-message overhead, in the spirit of chat formats. */
export function promptTokens(messages: StubMessage[]): number {
  return messages.reduce((n, m) => n + countTokens(m.content) + 4, 2);
}

function* words(seedHex: string): Generator<string> {
  // xorshift64* seeded from the request hash.
  let s = BigInt("0x" + seedHex.slice(0, 16)) | 1n;
  const mask = (1n << 64n) - 1n;
  for (;;) {
    s ^= s >> 12n;
    s ^= (s << 25n) & mask;
    s ^= s >> 27n;
    const r = (s * 2685821657736338717n) & mask;
    yield VOCAB[Number(r % BigInt(VOCAB.length))];
  }
}

export interface StubRequest {
  messages: StubMessage[];
  max_tokens?: number | null;
  temperature?: number | null;
  seed?: number | null;
}

export const STUB_MAX_TOKENS = 1_024;
export const STUB_DEFAULT_TOKENS = 64;

/** Generate the completion the stub "weights" produce for a request. Deterministic for a given weights hash. */
export function stubComplete(weightsHash: string, req: StubRequest): { content: string; promptTokens: number; completionTokens: number } {
  const n = Math.max(1, Math.min(req.max_tokens ?? STUB_DEFAULT_TOKENS, STUB_MAX_TOKENS));
  const seed = sha256Hex(`${weightsHash}|${canonicalJson(req.messages)}|${req.temperature ?? 0}|${req.seed ?? 0}`);
  const out = [STUB_LABEL];
  const gen = words(seed);
  while (out.length < n) out.push(gen.next().value as string);
  const content = out.join(" ");
  return { content, promptTokens: promptTokens(req.messages), completionTokens: countTokens(content) };
}
