/**
 * From a connected node to a paid one, for the dashboard's "Next steps" (docs/spec.md section 5):
 *
 *   GET  /v1/providers/:provider/onboarding             its nodes and its registration as last read from chain (public)
 *   POST /v1/providers/:provider/sync                   read the provider from chain now, update its connected nodes (public)
 *   POST /v1/providers/:provider/nodes/:signer/cosign   the node's receipt key signs its registration (provider session)
 *   POST /v1/providers/:provider/fund                   devnet SOL and CUSP USDC for the first stake (provider session)
 *
 * The gateway builds and signs nothing for the provider: the browser builds the transaction, the node checks and
 * co-signs it, the wallet signs it. `fund` pays from its own key (PROVIDER_FAUCET_KEY) and is off without one, so it can
 * never spend what settles providers' earnings.
 */
import type { Context, Hono } from "hono";
import { z } from "zod";

import { isPubkey } from "./auth/tokens";
import { acceptedManifest, findModel } from "./catalog/models";
import { chainProvider, gatewayStatus, namedOffers, offerFor, syncRegistry, type ChainProvider } from "./chain/registry";
import { STALE_MS, type EndpointRow } from "./directory/endpoints";
import { hexSeed, type Env } from "./env";
import { ApiError, badRequest, notFound } from "./errors";
import { DAY_MS } from "./faucet";
import { readJson } from "./http";
import { followSettlement } from "./live";
import { mintName, primaryMint } from "./payments/mints";
import { associatedTokenAddress, buildTransaction, concat, createAtaIdempotentIx, JsonRpc, keySigner, RpcError, SYSTEM_PROGRAM, TOKEN_PROGRAM, u32le, u64le, u8, type Instruction } from "./payments/solana";

type OnboardEnv = Env & { SOLANA_RPC_URL?: string; CUSP_PROGRAM_ID?: string; PAYMENT_MINTS?: string; PROVIDER_FAUCET_KEY?: string; PROVIDER_FAUCET_MICRO?: string; PROVIDER_FAUCET_LAMPORTS?: string; PROVIDER_FAUCET_DAILY?: string };

/** Nodes listed per address: anyone can dial in and name any provider, so the list is bounded. */
const MAX_NODES = 12;
/** A node not seen for this long is no longer part of getting started. */
const NODE_KEEP_MS = 7 * DAY_MS;
/** Claims per wallet and per network address, each in 24 hours. */
const FUND_PER_WALLET = 1;
const FUND_PER_IP = 1;
/** Alert when the faucet key holds less than this many full claims. */
const LOW_CLAIMS = 4n;
/** The RPC simulated the transaction, refused it and did not forward it. */
const PREFLIGHT_FAILED = -32002;
/** Left in the faucet key for fees and the new wallet's token account. */
const FEE_RESERVE = 5_000_000n;

export interface FundTerms {
  usdcMicro: bigint;
  lamports: bigint;
  perDay: number;
}

/** What `fund` hands out, or null when this gateway has no faucet key or is not on devnet. */
export function fundTerms(env: OnboardEnv): FundTerms | null {
  if (!env.PROVIDER_FAUCET_KEY || !env.SOLANA_RPC_URL || (env.CLUSTER ?? "devnet") !== "devnet") return null;
  const big = (v: string | undefined, d: bigint) => (v && /^\d+$/.test(v) ? BigInt(v) : d);
  return { usdcMicro: big(env.PROVIDER_FAUCET_MICRO, 25_000_000n), lamports: big(env.PROVIDER_FAUCET_LAMPORTS, 50_000_000n), perDay: Number(big(env.PROVIDER_FAUCET_DAILY, 10n)) };
}

const faucetKey = (env: OnboardEnv) => keySigner(hexSeed(env.PROVIDER_FAUCET_KEY!).seed);

async function holdings(rpc: JsonRpc, wallet: string, mint: string): Promise<{ lamports: bigint; micro: bigint }> {
  const [lamports, micro] = await Promise.all([rpc.getBalance(wallet), rpc.getTokenBalance(associatedTokenAddress(mint, wallet))]);
  return { lamports: BigInt(lamports), micro: micro ?? 0n };
}

/** Whether the faucet key is running out: fewer than LOW_CLAIMS full claims left in either coin. */
export const faucetLow = (t: FundTerms, held: { lamports: bigint; micro: bigint }): boolean => held.micro < t.usdcMicro * LOW_CLAIMS || held.lamports < t.lamports * LOW_CLAIMS + FEE_RESERVE;

/** Scheduled: read the faucet key's balances, keep them for /v1/status, and log an alert when they run low. */
export async function checkFaucet(env: OnboardEnv): Promise<void> {
  const t = fundTerms(env);
  if (!t) return;
  const address = faucetKey(env).publicKey;
  const held = await holdings(new JsonRpc(env.SOLANA_RPC_URL!, { retries: 2 }), address, primaryMint(env));
  const low = faucetLow(t, held);
  if (low) console.log(`provider faucet low: ${address} has ${(Number(held.lamports) / 1e9).toFixed(3)} SOL and ${(Number(held.micro) / 1e6).toFixed(2)} CUSP USDC`);
  await env.DB.prepare("INSERT OR REPLACE INTO provider_faucet (id, lamports, usdc_micro, low, checked_at) VALUES (1, ?, ?, ?, ?)").bind(Number(held.lamports), held.micro.toString(), low ? 1 : 0, Date.now()).run();
}

/** For `/v1/status`: "off", "ok" or what is left when low. */
export async function faucetStatus(env: OnboardEnv, now = Date.now()): Promise<string> {
  if (!fundTerms(env)) return "off";
  const r = await env.DB.prepare("SELECT lamports, usdc_micro, low, checked_at FROM provider_faucet WHERE id = 1").first<{ lamports: number; usdc_micro: string; low: number; checked_at: number }>().catch(() => null);
  if (!r || r.checked_at < now - 3_600_000) return "not checked yet";
  return r.low ? `low: ${(r.lamports / 1e9).toFixed(3)} SOL, ${(Number(r.usdc_micro) / 1e6).toFixed(2)} CUSP USDC` : "ok";
}

/** What the directory should say about a row, given the provider as read from chain. */
export function expectedRow(chain: ChainProvider | null, row: Pick<EndpointRow, "signer" | "model" | "manifest_root"> & { community?: number }): { status: string; offerVersion: number | null } {
  if (!chain?.signers.includes(row.signer)) return { status: "unregistered", offerVersion: null };
  const cat = findModel(row.model);
  const known = row.community === 1 || !!(cat && acceptedManifest(cat, row.manifest_root));
  return { status: gatewayStatus(chain.status), offerVersion: (known && offerFor(chain.offers, cat?.id ?? row.model, row.manifest_root)?.version) || null };
}

const nodeObject = (env: Env, signer: string) => env.PROVIDERS.get(env.PROVIDERS.idFromName(signer));

type Row = Pick<EndpointRow, "provider" | "signer" | "model" | "manifest_root" | "status" | "offer_version" | "community">;

/** This provider's community models, to name its offers by. */
async function publishedBy(db: D1Database, provider: string): Promise<{ id: string; root: string }[]> {
  return (await db.prepare("SELECT id, fingerprint AS root FROM community_models WHERE provider = ?").bind(provider).all<{ id: string; root: string }>()).results;
}

async function refreshStale(env: Env, rows: Row[], chainOf: (provider: string) => Promise<ChainProvider | null>): Promise<number> {
  const stale = new Set<string>();
  for (const r of rows) {
    const want = expectedRow(await chainOf(r.provider), r);
    if (want.status !== r.status || want.offerVersion !== r.offer_version) stale.add(r.signer);
  }
  await Promise.all([...stale].map((s) => nodeObject(env, s).fetch("https://provider/refresh", { method: "POST" }).then((x) => x.body?.cancel(), (e: unknown) => console.log(`refresh ${s}: ${String(e)}`))));
  return stale.size;
}

const CONNECTED = "SELECT provider, signer, model, manifest_root, status, offer_version, community FROM endpoints WHERE connected = 1 AND operator != 'cusp'";

/**
 * After the cron has read the registry: nodes that stayed connected while their provider registered, re-priced or was
 * admitted take the change now instead of at their next reconnect.
 */
export async function refreshChangedNodes(env: Env, house: Set<string>): Promise<number> {
  const { results } = await env.DB.prepare(CONNECTED).all<Row>();
  const seen = new Map<string, Promise<ChainProvider | null>>();
  return refreshStale(env, results.filter((r) => !house.has(r.provider)), (p) => {
    if (!seen.has(p)) seen.set(p, chainProvider(env.DB, p));
    return seen.get(p)!;
  });
}

/** One SOL and one USDC transfer (creating the token account) from the faucet key. */
export function fundInstructions(from: string, to: string, mint: string, t: Pick<FundTerms, "usdcMicro" | "lamports">): Instruction[] {
  const out: Instruction[] = [];
  if (t.lamports > 0n)
    out.push({ programId: SYSTEM_PROGRAM, data: concat(u32le(2), u64le(t.lamports)), keys: [{ pubkey: from, isSigner: true, isWritable: true }, { pubkey: to, isSigner: false, isWritable: true }] });
  if (t.usdcMicro > 0n)
    out.push(createAtaIdempotentIx(from, to, mint), {
      programId: TOKEN_PROGRAM,
      data: concat(u8(12), u64le(t.usdcMicro), u8(6)),
      keys: [
        { pubkey: associatedTokenAddress(mint, from), isSigner: false, isWritable: true },
        { pubkey: mint, isSigner: false, isWritable: false },
        { pubkey: associatedTokenAddress(mint, to), isSigner: false, isWritable: true },
        { pubkey: from, isSigner: true, isWritable: false },
      ],
    });
  return out;
}

/** What the wallet still lacks: nothing for a coin it already holds enough of. */
export function shortfall(t: FundTerms, held: { micro: bigint; lamports: bigint }): Pick<FundTerms, "usdcMicro" | "lamports"> {
  return { usdcMicro: held.micro >= t.usdcMicro ? 0n : t.usdcMicro - held.micro, lamports: held.lamports * 2n >= t.lamports ? 0n : t.lamports };
}

export function registerOnboardingRoutes<E extends { Bindings: Env }>(app: Hono<E>, auth: { session: (c: Context<E>) => Promise<string>; ipHash: (c: Context<E>) => Promise<string>; houseProviders: (env: Env) => Set<string> }): void {
  const providerParam = (c: Context<E>): string => {
    const p = c.req.param("provider") ?? "";
    if (!isPubkey(p)) throw badRequest("invalid_provider", "provider must be a wallet address");
    return p;
  };
  const owner = async (c: Context<E>): Promise<string> => {
    const p = providerParam(c);
    if ((await auth.session(c)) !== p) throw new ApiError(403, "authentication_error", "not_your_provider", "sign in with this provider's own wallet");
    return p;
  };

  app.get("/v1/providers/:provider/onboarding", async (c) => {
    const provider = providerParam(c);
    const now = Date.now();
    const [chain, published, rows] = await Promise.all([
      chainProvider(c.env.DB, provider),
      publishedBy(c.env.DB, provider),
      c.env.DB.prepare("SELECT * FROM endpoints WHERE provider = ? AND last_seen > ? ORDER BY connected DESC, last_seen DESC").bind(provider, now - NODE_KEEP_MS).all<EndpointRow>().then((r) => r.results),
    ]);
    const signers = [...new Set(rows.map((r) => r.signer))].slice(0, MAX_NODES);
    const nodes = await Promise.all(
      signers.map(async (signer) => {
        const mine = rows.filter((r) => r.signer === signer);
        const connected = mine.some((r) => r.connected === 1 && now - r.last_seen < STALE_MS);
        // The version and what the node can do are known only to its live connection.
        const info = connected ? await nodeObject(c.env, signer).fetch("https://provider/info").then((r) => r.json() as Promise<{ node?: { version?: string; features?: string[] } | null }>).catch(() => null) : null;
        return {
          signer,
          connected,
          last_seen: Math.max(...mine.map((r) => r.last_seen)),
          version: info?.node?.version ?? null,
          cosign: !!info?.node?.features?.includes("cosign"),
          registered: !!chain?.signers.includes(signer),
          // Rows of models a connected node no longer announces stay in the directory, disconnected.
          models: mine.filter((r) => !connected || r.connected === 1).map((r) => {
            const cat = findModel(r.model);
            return { id: r.model, manifest_root: r.manifest_root, accepted: r.community === 1 || !!(cat && acceptedManifest(cat, r.manifest_root)), community: r.community === 1, quantization: r.quantization, context_length: r.context_length, max_output: r.max_output, supports: JSON.parse(r.supports) as unknown, routable: r.routable === 1 && connected, reason: r.reason, phase: r.phase };
          }),
        };
      }),
    );
    const t = fundTerms(c.env);
    return c.json(
      {
        provider,
        house: auth.houseProviders(c.env).has(provider),
        chain: chain ? { status: chain.status, name: chain.name, stake_micro: chain.stakeMicro, stake_mint: chain.stakeMint ?? null, signers: chain.signers, offers: namedOffers(chain.offers, published) } : null,
        nodes,
        fund: t ? { usdc_micro: t.usdcMicro.toString(), lamports: t.lamports.toString(), mint: primaryMint(c.env), mint_name: mintName(primaryMint(c.env)) } : null,
      },
      200,
      { "cache-control": "no-store" },
    );
  });

  app.post("/v1/providers/:provider/sync", async (c) => {
    const provider = providerParam(c);
    const n = await syncRegistry(c.env as OnboardEnv, provider);
    if (n === null) throw new ApiError(503, "server_error", "chain_unavailable", "this gateway cannot read the chain right now");
    const chain = await chainProvider(c.env.DB, provider);
    const { results } = await c.env.DB.prepare(`${CONNECTED} AND provider = ?`).bind(provider).all<Row>();
    const refreshed = auth.houseProviders(c.env).has(provider) ? 0 : await refreshStale(c.env, results, async () => chain);
    // The same call follows `cusp-node settle`: read the payout channel too, so Earnings shows it now.
    if (chain) await followSettlement(c.env as OnboardEnv, provider).catch((e: unknown) => console.log(`settlement ${provider}: ${String(e)}`));
    return c.json({ provider, registered: !!chain, status: chain?.status ?? null, signers: chain?.signers ?? [], offers: chain ? namedOffers(chain.offers, await publishedBy(c.env.DB, provider)) : {}, refreshed }, 200, { "cache-control": "no-store" });
  });

  app.post("/v1/providers/:provider/nodes/:signer/cosign", async (c) => {
    const provider = await owner(c);
    const signer = c.req.param("signer") ?? "";
    if (!isPubkey(signer)) throw badRequest("invalid_signer", "signer must be a receipt key");
    const body = await readJson(c.req.raw, z.object({ message: z.string().max(1700).regex(/^[A-Za-z0-9+/]+={0,2}$/, "must be a base64 transaction message") }));
    // Only an object that already serves this provider is asked, so a made-up key does not create one.
    if (!(await c.env.DB.prepare("SELECT 1 FROM endpoints WHERE signer = ? AND provider = ? LIMIT 1").bind(signer, provider).first())) throw notFound("node_not_found", "no such node for this provider");
    const r = await nodeObject(c.env, signer).fetch("https://provider/cosign", { method: "POST", body: JSON.stringify({ provider, message: body.message }) });
    return new Response(await r.text(), { status: r.status, headers: { "content-type": "application/json" } });
  });

  app.post("/v1/providers/:provider/fund", async (c) => {
    const provider = await owner(c);
    const env = c.env as OnboardEnv;
    const t = fundTerms(env);
    if (!t) throw new ApiError(503, "server_error", "fund_off", "this gateway does not hand out devnet funds");
    const rpc = new JsonRpc(env.SOLANA_RPC_URL!, { retries: 2 });
    const mint = primaryMint(env);
    const key = faucetKey(env);
    const [held, left] = await Promise.all([holdings(rpc, provider, mint), holdings(rpc, key.publicKey, mint)]);
    const give = shortfall(t, held);
    if (!give.usdcMicro && !give.lamports) throw new ApiError(409, "invalid_request_error", "fund_not_needed", "this wallet already holds enough to register");
    if (left.micro < give.usdcMicro || left.lamports < give.lamports + FEE_RESERVE) {
      console.log(`provider faucet empty: ${key.publicKey} cannot cover a claim`);
      throw new ApiError(503, "server_error", "fund_empty", "the devnet faucet is empty right now; try again later");
    }
    const now = Date.now();
    const since = now - DAY_MS;
    const ip = await auth.ipHash(c);
    // The limits are part of the insert, so two requests at once cannot both pass them.
    const claim = await env.DB.prepare(
      `INSERT INTO provider_funds (provider, at, ip_hash, usdc_micro, lamports) SELECT ?1, ?2, ?3, ?4, ?5
        WHERE (SELECT COUNT(*) FROM provider_funds WHERE provider = ?1 AND at > ?6) < ?7
          AND (SELECT COUNT(*) FROM provider_funds WHERE ip_hash = ?3 AND at > ?6) < ?8
          AND (SELECT COUNT(*) FROM provider_funds WHERE at > ?6) < ?9`,
    )
      .bind(provider, now, ip, give.usdcMicro.toString(), Number(give.lamports), since, FUND_PER_WALLET, FUND_PER_IP, t.perDay)
      .run();
    if (!claim.meta.changes) throw new ApiError(429, "rate_limit_error", "fund_limit", "devnet funds were already sent in the last 24 hours to this wallet or this network, or today's total is used up");
    const release = () => env.DB.prepare("DELETE FROM provider_funds WHERE provider = ? AND at = ?").bind(provider, now).run();
    let tx: Awaited<ReturnType<typeof buildTransaction>>;
    try {
      const { blockhash } = await rpc.getLatestBlockhash();
      tx = await buildTransaction(key, fundInstructions(key.publicKey, provider, mint, give), blockhash);
    } catch (e) {
      await release();
      throw e;
    }
    // Recorded before it is sent: after a timeout the transfer may still land, so only an outright refusal frees the claim.
    await env.DB.prepare("UPDATE provider_funds SET signature = ? WHERE provider = ? AND at = ?").bind(tx.signature, provider, now).run();
    try {
      await rpc.sendTransaction(tx.wire);
    } catch (e) {
      if (e instanceof RpcError && e.code === PREFLIGHT_FAILED) await release();
      throw e;
    }
    return c.json({ provider, signature: tx.signature, usdc_micro: give.usdcMicro.toString(), lamports: give.lamports.toString() });
  });
}
