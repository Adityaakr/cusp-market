/** Test fixture: a small GGUF header, never real weights. */
/** A GGUF v3 header with these key-values, then a big tokenizer array the parser must skip or stop in. */
export function gguf(kv: Record<string, string | number>, opts: { tokens?: number } = {}): Buffer {
  const parts: Buffer[] = [];
  const u32 = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n);
    return b;
  };
  const u64 = (n: number) => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(BigInt(n));
    return b;
  };
  const str = (s: string) => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s)]);
  const entries = Object.entries(kv);
  const tokens = opts.tokens ?? 0;
  parts.push(Buffer.from("GGUF"), u32(3), u64(0), u64(entries.length + (tokens ? 1 : 0)));
  for (const [k, v] of entries) {
    parts.push(str(k));
    if (typeof v === "string") parts.push(u32(8), str(v));
    else parts.push(u32(4), u32(v));
  }
  if (tokens) {
    parts.push(str("tokenizer.ggml.tokens"), u32(9), u32(8), u64(tokens));
    for (let i = 0; i < tokens; i++) parts.push(str(`tok${i}`));
  }
  return Buffer.concat(parts);
}

