/** ULID: 48-bit ms time + 80 random bits, Crockford base32. Sortable request ids. */
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function ulid(now = Date.now(), rand: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  let t = now;
  let time = "";
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32] + time;
    t = Math.floor(t / 32);
  }
  const r = rand(10);
  let bits = 0n;
  for (const b of r) bits = (bits << 8n) | BigInt(b);
  let rnd = "";
  for (let i = 0; i < 16; i++) {
    rnd = CROCKFORD[Number(bits & 31n)] + rnd;
    bits >>= 5n;
  }
  return time + rnd;
}

export function randomU32(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0]!;
}

export function randomHex(bytes: number): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
