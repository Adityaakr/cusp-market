/**
 * `GET /v1/node/vouchers?provider=<authority>`: a provider's latest leg-2 voucher and its ledger, for nodes that
 * settle on their own schedule or missed a voucher frame on the WebSocket.
 *
 * Signed with `x-cusp-auth` by one of the provider's receipt keys, owner = the provider authority, no channel, empty
 * body. Vouchers only ever pay the provider, so the signature keeps the provider's earnings private rather than
 * guarding money; nonces are still single use.
 *
 * The route is mounted by the api (`app.get("/v1/node/vouchers", (c) => handleNodeVouchers(c.req.raw, deps))`).
 */
import type { VoucherFrame } from "@cusp/sdk/node-protocol";

import { PAYMENT_CHANNELS_PROGRAM } from "./channels";
import type { LedgerSnapshot } from "./provider-ledger";
import { verifyRequestAuth } from "./request-auth";

export const NODE_VOUCHERS_PATH = "/v1/node/vouchers";

export interface NodeVouchersDeps {
  /** The provider's ledger (the ProviderLedger Durable Object, or the engine in tests). */
  ledger(provider: string): { latest(provider: string): Promise<VoucherFrame | null>; snapshot(provider: string): Promise<LedgerSnapshot> };
  /** Whether `signer` is a receipt key the provider registered (the directory, or the chain registry). */
  isProviderSigner(provider: string, signer: string): Promise<boolean>;
  /** Records a nonce; false when it was seen before (within the skew window). */
  useNonce(provider: string, signer: string, nonce: string): Promise<boolean>;
  /** Leg-2 chain facts a node needs to claim: mint and the program's treasury owner. */
  chain: { mint: string; treasuryOwner: string; cluster: string };
  /** The provider's chosen payout mint, if any (its next channel opens in it). */
  payoutMint?: (provider: string) => Promise<string | null>;
  now?: () => number;
}

export interface NodeVouchersBody {
  provider: string;
  voucher: VoucherFrame | null;
  ledger: LedgerSnapshot;
  program: string;
  /** The mint the provider's money is in: its current channel's, else the payout mint its next channel opens in. */
  mint: string;
  /** The payout mint the provider chose (or the default): its next channel opens in it. */
  payoutMint: string;
  treasuryOwner: string;
  cluster: string;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const error = (status: number, code: string, message: string) => json(status, { error: { code, message } });

export async function handleNodeVouchers(req: Request, deps: NodeVouchersDeps): Promise<Response> {
  if (req.method !== "GET") return error(405, "method_not_allowed", "GET only");
  const url = new URL(req.url);
  const provider = url.searchParams.get("provider") ?? "";
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(provider)) return error(400, "invalid_provider", "provider must be the provider authority (base58)");
  const now = Math.floor((deps.now ?? Date.now)() / 1000);
  const auth = verifyRequestAuth(req.headers.get("x-cusp-auth"), { method: "GET", path: NODE_VOUCHERS_PATH, owner: provider, channel: null, body: "" }, now);
  if (!auth.ok) return error(401, "unauthorized", auth.reason);
  if (!(await deps.isProviderSigner(provider, auth.signer))) return error(403, "not_a_provider_key", `${auth.signer} is not a receipt key of ${provider}`);
  if (!(await deps.useNonce(provider, auth.signer, auth.nonce))) return error(401, "replayed", "nonce already used");
  const ledger = deps.ledger(provider);
  const [voucher, snapshot] = await Promise.all([ledger.latest(provider), ledger.snapshot(provider)]);
  const payoutMint = (deps.payoutMint ? await deps.payoutMint(provider).catch(() => null) : null) ?? deps.chain.mint;
  const mint = snapshot.channel && snapshot.channel.status !== "closed" && snapshot.channel.mint ? snapshot.channel.mint : payoutMint;
  const body: NodeVouchersBody = { provider, voucher, ledger: snapshot, program: PAYMENT_CHANNELS_PROGRAM, mint, payoutMint, treasuryOwner: deps.chain.treasuryOwner, cluster: deps.chain.cluster };
  return json(200, body);
}

/** The ProviderLedger RPC surface the route needs (the Durable Object stub satisfies it). */
export interface ProviderLedgerStub {
  latest(provider: string): Promise<VoucherFrame | null>;
  snapshot(provider: string): Promise<LedgerSnapshot>;
  useNonce(provider: string, signer: string, nonce: string): Promise<boolean>;
}

/**
 * Deps for the Worker: ledgers and nonces in the `PROVIDER_LEDGER` namespace (one object per provider). The api
 * supplies `isProviderSigner` from its directory of registered receipt keys.
 */
export function nodeVouchersDeps(
  ns: { idFromName(name: string): DurableObjectId; get(id: DurableObjectId): unknown },
  isProviderSigner: NodeVouchersDeps["isProviderSigner"],
  chain: NodeVouchersDeps["chain"],
  payoutMint?: NodeVouchersDeps["payoutMint"],
): NodeVouchersDeps {
  const stub = (provider: string) => ns.get(ns.idFromName(provider)) as ProviderLedgerStub;
  return {
    ledger: (provider) => stub(provider),
    isProviderSigner,
    useNonce: (provider, signer, nonce) => stub(provider).useNonce(provider, signer, nonce),
    chain,
    ...(payoutMint ? { payoutMint } : {}),
  };
}
