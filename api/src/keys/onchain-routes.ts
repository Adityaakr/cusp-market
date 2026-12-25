/**
 * The routes for agents on chain (docs/agent-wallets.md, "On chain").
 *
 * For the owner, with the wallet session. Each returns an unsigned transaction for the owner's wallet, and `confirm`
 * then reads the result from chain; nothing here is recorded on a caller's word:
 *
 *   POST /v1/keys/{prefix}/onchain/register  { agent_key }         register the agent (its key co-signs)
 *   POST /v1/keys/{prefix}/onchain/policy                          write the hash of the current rules
 *   POST /v1/keys/{prefix}/onchain/revoke                          mark it revoked, for good
 *   POST /v1/keys/{prefix}/onchain/fund      { amount_micro, mint? }  open its channel, or top it up
 *   POST /v1/keys/{prefix}/onchain/confirm   { agent_key?, signature?, channel? }
 *
 * For anyone: GET /v1/agents/{agent}, GET /v1/agents/{agent}/outcomes, GET /v1/agents/{agent}/card.json.
 */
import { AGENT_REGISTRY_8004_DEVNET, AGENT_ROLE, agentAccount, registrationProblem, type AgentRegistration } from "@cusp/sdk/agent-onchain";
import { registryEventsFromLogs, summarizeFeedback, type NewFeedbackEvent } from "@cusp/sdk/registry-events";
import type { Context, Hono } from "hono";
import { z } from "zod";

import { buildOpen, buildTopUp, channelConfig, ChannelRequestError, readOwnChannel } from "../account-channels";
import type { Env } from "../env";
import { ApiError, badRequest, notFound } from "../errors";
import { BoundedCache, readJson } from "../http";
import { sessionCreditMicro } from "../payments/session-mode";
import { isAddress, type JsonRpc } from "../payments/solana";
import type { BalanceView } from "../payments/types";
import { agentPage, buildPolicyUpdate, buildRegister, buildRevoke, hashOfPolicy, readRegistration, registrationError, registryRpc, type RegistrationReader } from "./onchain";
import { POLICY_COLUMNS, policyOf, policyView, type KeyPolicy, type PolicyRow } from "./policy";

/** The columns of `api_keys` 0023 added. */
export interface OnchainRow {
  agent_key: string | null;
  registered_at: number | null;
  register_tx: string | null;
  chain_policy_hash: string | null;
  chain_revoked: number;
  chain_read_at: number | null;
}
export const ONCHAIN_COLUMNS = "agent_key, registered_at, register_tx, chain_policy_hash, chain_revoked, chain_read_at";

export type AgentRow = PolicyRow & OnchainRow & { hash: string; account: string; prefix: string; name: string; created_at: number; revoked_at: number | null };
const AGENT_SELECT = `SELECT hash, account, prefix, name, created_at, revoked_at, ${ONCHAIN_COLUMNS}, ${POLICY_COLUMNS} FROM api_keys`;

/** CUSP's attestor on devnet: only its feedback counts as attested (docs/solana-ai.md). */
const ATTESTORS = ["5SEzryoSCWBqyL49Nyx1hGdhnUqc5L54MnzTwVgUv24o"];

export interface ChannelRow {
  channel: string;
  key_hash: string;
  mint: string | null;
  deposit_micro: string;
  created_at: number;
}
export async function channelsOf(db: D1Database, hashes: string[]): Promise<ChannelRow[]> {
  if (!hashes.length) return [];
  return (await db.prepare(`SELECT channel, key_hash, mint, deposit_micro, created_at FROM agent_channels WHERE key_hash IN (${hashes.map(() => "?").join(", ")}) ORDER BY created_at DESC`).bind(...hashes).all<ChannelRow>()).results;
}

const channelLedger = (env: Env, channel: string) => env.LEDGER.get(env.LEDGER.idFromName(`chan:${channel}`));

export interface ChannelView {
  address: string;
  status: string;
  mint: string | null;
  deposit_micro: string;
  spent_micro: string;
  left_micro: string;
}
/** A channel as the ledger that bills it sees it. */
async function channelView(env: Env, row: ChannelRow): Promise<ChannelView> {
  const v = ((await channelLedger(env, row.channel).view(row.channel, `chan:${row.channel}`)) as BalanceView).channel;
  const deposit = BigInt(v?.depositMicro ?? row.deposit_micro);
  const spent = BigInt(v?.spentMicro ?? "0");
  return { address: row.channel, status: v?.status ?? "open", mint: row.mint, deposit_micro: deposit.toString(), spent_micro: spent.toString(), left_micro: (deposit > spent ? deposit - spent : 0n).toString() };
}

export type OnchainState = "active" | "policy_hash_mismatch" | "revoked";
export interface OnchainView {
  agent: string;
  registry_account: string;
  registered_at: number | null;
  register_tx: string | null;
  policy_hash: string;
  onchain_policy_hash: string | null;
  state: OnchainState;
  read_at: number | null;
  page: string;
  channel: ChannelView | null;
}

/** A key's `onchain` field: null until its owner registers it. The newest channel is its budget. */
export async function onchainView(env: Env, row: PolicyRow & OnchainRow, channels: ChannelRow[]): Promise<OnchainView | null> {
  if (!row.agent_key) return null;
  const hash = hashOfPolicy(policyOf(row));
  return {
    agent: row.agent_key,
    registry_account: agentAccount(row.agent_key),
    registered_at: row.registered_at,
    register_tx: row.register_tx,
    policy_hash: hash,
    onchain_policy_hash: row.chain_policy_hash,
    state: row.chain_revoked ? "revoked" : row.chain_policy_hash === hash ? "active" : "policy_hash_mismatch",
    read_at: row.chain_read_at,
    page: agentPage(row.agent_key),
    channel: channels[0] ? await channelView(env, channels[0]) : null,
  };
}

/** Keep what the chain said about an agent, so lists need no RPC call. */
async function recordReading(db: D1Database, hash: string, r: AgentRegistration, at: number): Promise<void> {
  await db.prepare("UPDATE api_keys SET chain_policy_hash = ?, chain_revoked = ?, chain_read_at = ? WHERE hash = ?").bind(r.policyHash, r.revoked ? 1 : 0, at, hash).run();
}

const channelErrorType = { 400: "invalid_request_error", 404: "not_found_error", 409: "invalid_request_error", 503: "server_error" } as const;

export interface AttestedOutcome {
  kind: string;
  value: string;
  decimals: number;
  score: number | null;
  uri: string;
  hash: string | null;
  slot: string;
  signature: string;
}
export interface Outcomes {
  attestors: string[];
  count: number;
  revoked: number;
  outcomes: AttestedOutcome[];
  /** Feedback from anyone else, which CUSP did not check. */
  others: { count: number; clients: number };
  /** True when the agent has more transactions than were read. */
  partial: boolean;
  read_at: number;
}
/** How many of the agent's latest transactions are read for its outcomes. */
const OUTCOME_TXS = 40;

/** What CUSP's attestor wrote about an agent, from the registry's own events in the agent's latest transactions. */
export async function readOutcomes(rpc: Pick<JsonRpc, "call">, agent: string, now = Date.now()): Promise<Outcomes> {
  // The registry's record is in every transaction that writes feedback about it.
  const sigs = await rpc.call<{ signature: string; err: unknown }[]>("getSignaturesForAddress", [agentAccount(agent), { limit: OUTCOME_TXS, commitment: "confirmed" }]);
  const ok = sigs.filter((s) => !s.err);
  const events: { e: ReturnType<typeof registryEventsFromLogs>[number]; signature: string }[] = [];
  for (let i = 0; i < ok.length; i += 5) {
    const batch = await Promise.all(ok.slice(i, i + 5).map(async ({ signature }) => ({ signature, tx: await rpc.call<{ meta?: { err: unknown; logMessages?: string[] | null } | null } | null>("getTransaction", [signature, { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" }]) })));
    for (const { signature, tx } of batch) if (tx?.meta && !tx.meta.err) for (const e of registryEventsFromLogs(tx.meta.logMessages ?? [], AGENT_REGISTRY_8004_DEVNET)) events.push({ e, signature });
  }
  const { attested, others } = summarizeFeedback(agent, events.map((x) => x.e), ATTESTORS);
  const gone = new Set(events.flatMap(({ e }) => (e.kind === "revoked" && e.asset === agent ? [`${e.client}:${e.feedbackIndex}`] : [])));
  const ours = events.filter((x): x is { e: NewFeedbackEvent; signature: string } => x.e.kind === "feedback" && x.e.asset === agent && ATTESTORS.includes(x.e.client) && !gone.has(`${x.e.client}:${x.e.feedbackIndex}`));
  return {
    attestors: ATTESTORS,
    count: attested.count,
    revoked: attested.revoked,
    outcomes: ours.map(({ e, signature }) => ({ kind: e.tag1, value: e.value.toString(), decimals: e.valueDecimals, score: e.score, uri: e.feedbackUri, hash: e.feedbackFileHash, slot: e.slot.toString(), signature })),
    others,
    partial: sigs.length === OUTCOME_TXS,
    read_at: now,
  };
}
const outcomeCache = new BoundedCache<Outcomes>(1000);
const OUTCOME_CACHE_MS = 5 * 60_000;

export interface OnchainDeps<E extends { Bindings: Env }> {
  session: (c: Context<E>) => Promise<string>;
  /** Forget cached keys: one of them changed. */
  changed: () => void;
  /** The owner's view of one key. */
  view: (env: Env, account: string, prefix: string) => Promise<unknown>;
  spend: (env: Env, account: string, hash: string) => Promise<{ todayMicro: string; totalMicro: string }>;
  reader: RegistrationReader;
}

export function registerOnchainRoutes<E extends { Bindings: Env }>(app: Hono<E>, d: OnchainDeps<E>): void {
  const agentKey = z.string("agent_key must be the agent's public key (base58)").refine(isAddress, "agent_key must be the agent's public key (base58)");
  const apiUrl = (c: Context<E>) => c.env.PUBLIC_API_URL ?? new URL(c.req.url).origin;

  const owned = async (c: Context<E>, o: { revoked?: boolean } = {}): Promise<AgentRow> => {
    const account = await d.session(c);
    const row = await c.env.DB.prepare(`${AGENT_SELECT} WHERE account = ? AND prefix = ?`).bind(account, c.req.param("prefix")).first<AgentRow>();
    if (!row || (row.revoked_at && !o.revoked)) throw notFound("key_not_found", "no active key with that prefix");
    return row;
  };
  const registered = async (c: Context<E>, o: { revoked?: boolean } = {}) => {
    const row = await owned(c, o);
    if (!row.agent_key) throw new ApiError(409, "invalid_request_error", "agent_not_registered", "register this agent on chain first");
    return { ...row, agent_key: row.agent_key };
  };

  app.post("/v1/keys/:prefix/onchain/register", async (c) => {
    const row = await owned(c);
    const body = await readJson(c.req.raw, z.object({ agent_key: agentKey }));
    if (row.agent_key) throw new ApiError(409, "invalid_request_error", "already_registered", `this agent is registered as ${row.agent_key}`);
    const taken = await c.env.DB.prepare("SELECT 1 FROM api_keys WHERE agent_key = ?").bind(body.agent_key).first();
    if (taken) throw new ApiError(409, "invalid_request_error", "agent_key_taken", "another agent already uses this key; make a new one for each agent");
    const rpc = await registryRpc(c.env);
    if (await readRegistration(rpc, body.agent_key)) throw new ApiError(409, "invalid_request_error", "already_registered", "this key is already in the registry: confirm it instead of registering it again");
    return c.json({ agent: body.agent_key, ...(await buildRegister(rpc, { agent: body.agent_key, owner: row.account, policy: policyOf(row), apiUrl: apiUrl(c) })) });
  });

  app.post("/v1/keys/:prefix/onchain/policy", async (c) => {
    const row = await registered(c);
    return c.json({ agent: row.agent_key, ...(await buildPolicyUpdate(await registryRpc(c.env), { agent: row.agent_key, owner: row.account, policy: policyOf(row) })) });
  });

  // Also after the key itself was revoked here: that takes effect first, and this makes it public.
  app.post("/v1/keys/:prefix/onchain/revoke", async (c) => {
    const row = await registered(c, { revoked: true });
    return c.json({ agent: row.agent_key, ...(await buildRevoke(await registryRpc(c.env), { agent: row.agent_key, owner: row.account })) });
  });

  const channels = async <T>(c: Context<E>, run: (cfg: NonNullable<ReturnType<typeof channelConfig>>, rpc: JsonRpc) => Promise<T>): Promise<T> => {
    const cfg = channelConfig(c.env);
    if (!cfg) throw new ApiError(503, "server_error", "channels_unavailable", "payment channels are not enabled on this gateway");
    try {
      return await run(cfg, await registryRpc(c.env));
    } catch (e) {
      if (e instanceof ChannelRequestError) throw new ApiError(e.status, channelErrorType[e.status], e.code, e.message);
      throw e;
    }
  };

  app.post("/v1/keys/:prefix/onchain/fund", async (c) => {
    const row = await registered(c);
    const body = await readJson(c.req.raw, z.object({ amount_micro: z.string("amount_micro must be micro-USDC as a string of digits").regex(/^[1-9][0-9]{0,11}$/, "must be micro-USDC as a string of digits"), mint: z.string().optional() }));
    const [open] = await channelsOf(c.env.DB, [row.hash]);
    return channels(c, async (cfg, rpc) => {
      const live = open ? await channelView(c.env, open) : null;
      if (live?.status === "open") return c.json({ kind: "top_up", ...(await buildTopUp(cfg, rpc, row.account, live.address, body.amount_micro)) });
      return c.json({ kind: "open", ...(await buildOpen(cfg, rpc, row.account, { depositMicro: body.amount_micro, signer: row.agent_key, ...(body.mint ? { mint: body.mint } : {}) })) });
    });
  });

  app.post("/v1/keys/:prefix/onchain/confirm", async (c) => {
    const row = await owned(c, { revoked: true });
    const body = await readJson(c.req.raw, z.object({ agent_key: agentKey.optional(), signature: z.string().max(100).regex(/^[1-9A-HJ-NP-Za-km-z]+$/).optional(), channel: z.string().refine(isAddress, "channel must be a channel address (base58)").optional() }));
    const agent = row.agent_key ?? body.agent_key;
    if (!agent) throw badRequest("invalid_body", "agent_key is required");
    if (row.agent_key && body.agent_key && body.agent_key !== row.agent_key) throw new ApiError(409, "invalid_request_error", "already_registered", `this agent is registered as ${row.agent_key}`);
    const now = Date.now();
    const rpc = await registryRpc(c.env);
    const r = await readRegistration(rpc, agent);
    const want = { agent, owner: row.account, policyHash: hashOfPolicy(policyOf(row)) };
    const problem = registrationProblem(r, want);
    // A changed hash or a revocation is what the chain says about this agent; the rest means it is not this agent's.
    if (!r || (problem && problem !== "policy_hash_mismatch" && problem !== "revoked")) {
      if (!r) throw new ApiError(409, "invalid_request_error", "agent_not_registered", "the registration is not on chain yet: send the transaction first, or wait for it to confirm");
      throw registrationError(problem!, r, want.policyHash);
    }
    if (!row.agent_key) {
      const set = await c.env.DB.prepare("UPDATE OR IGNORE api_keys SET agent_key = ?, registered_at = ?, register_tx = ? WHERE hash = ? AND agent_key IS NULL").bind(agent, now, body.signature ?? null, row.hash).run();
      if (!set.meta.changes) throw new ApiError(409, "invalid_request_error", "agent_key_taken", "another agent already uses this key; make a new one for each agent");
    }
    await recordReading(c.env.DB, row.hash, r, now);
    d.reader.put(agent, { registration: r, at: now });
    const channel = body.channel;
    if (channel) {
      await channels(c, async (cfg, chain) => {
        const { ch, info } = await readOwnChannel(cfg, chain, row.account, channel);
        if (ch.authorizedSigner !== agent) throw new ChannelRequestError(409, "channel_refused", "this channel is not signed for by this agent's key");
        const a = await channelLedger(c.env, channel).attachChannel(channel, { ...info, creditMicro: sessionCreditMicro(c.env) }, `chan:${channel}`);
        if (!a.ok) throw new ChannelRequestError(409, "channel_refused", a.reason);
        await c.env.DB.prepare("INSERT INTO agent_channels (channel, key_hash, account, mint, deposit_micro, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (channel) DO UPDATE SET deposit_micro = excluded.deposit_micro, mint = excluded.mint")
          .bind(channel, row.hash, row.account, ch.mint, ch.deposit.toString(), now)
          .run();
      });
    }
    d.changed();
    return c.json((await d.view(c.env, row.account, row.prefix)) as object);
  });

  // ---------------------------------------------------------------- public

  const publicAgent = async (c: Context<E>): Promise<AgentRow & { agent_key: string }> => {
    const agent = c.req.param("agent") ?? "";
    const row = isAddress(agent) ? await c.env.DB.prepare(`${AGENT_SELECT} WHERE agent_key = ?`).bind(agent).first<AgentRow>() : null;
    if (!row?.agent_key) throw notFound("agent_not_found", "no registered agent with this key");
    return { ...row, agent_key: row.agent_key };
  };

  /** The rules of a registered agent, without the switches that are not part of its policy. */
  const rulesOf = (p: KeyPolicy) => {
    const { paused: _p, paused_at: _at, ...rules } = policyView(p);
    return rules;
  };

  /** What anyone may see of a registered agent: its registration, its rules, its budget and what its receipts add up to. */
  app.get("/v1/agents/:agent", async (c) => {
    const row = await publicAgent(c);
    const read = await d.reader.get(row.agent_key, () => registryRpc(c.env, 1)).catch(() => null);
    if (read?.registration && (read.registration.policyHash !== row.chain_policy_hash || read.registration.revoked !== !!row.chain_revoked)) {
      await recordReading(c.env.DB, row.hash, read.registration, read.at);
      Object.assign(row, { chain_policy_hash: read.registration.policyHash, chain_revoked: read.registration.revoked ? 1 : 0, chain_read_at: read.at });
    }
    const [own, spend, counted, latest] = await Promise.all([
      channelsOf(c.env.DB, [row.hash]),
      d.spend(c.env, row.account, row.hash),
      c.env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(CAST(billed_micro AS INTEGER)), 0) AS micro FROM requests WHERE key_hash = ? AND receipt_hash IS NOT NULL").bind(row.hash).first<{ n: number; micro: number }>(),
      c.env.DB.prepare("SELECT id, created_at, model, billed_micro, tier, receipt_hash FROM requests WHERE key_hash = ? AND receipt_hash IS NOT NULL ORDER BY created_at DESC LIMIT 10").bind(row.hash).all(),
    ]);
    const onchain = await onchainView(c.env, row, own);
    return c.json({
      agent: row.agent_key,
      name: row.name,
      owner: row.account,
      role: AGENT_ROLE,
      created_at: row.created_at,
      revoked: !!row.revoked_at || !!row.chain_revoked,
      rules: rulesOf(policyOf(row)),
      registry: { program: AGENT_REGISTRY_8004_DEVNET, cluster: c.env.CLUSTER ?? "devnet", ...onchain },
      spend: { today_micro: spend.todayMicro, total_micro: spend.totalMicro, receipts: counted?.n ?? 0, receipts_micro: String(counted?.micro ?? 0) },
      receipts: latest.results,
    });
  });

  app.get("/v1/agents/:agent/outcomes", async (c) => {
    const { agent_key } = await publicAgent(c);
    let out = outcomeCache.get(agent_key);
    if (!out) {
      out = await readOutcomes(await registryRpc(c.env), agent_key);
      outcomeCache.set(agent_key, out, OUTCOME_CACHE_MS);
    }
    return c.json(out);
  });

  /** The 8004 registration file the registry entry points at. */
  app.get("/v1/agents/:agent/card.json", async (c) => {
    const row = await publicAgent(c);
    c.header("cache-control", "public, max-age=300");
    return c.json({
      type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
      name: row.name,
      description: "A buyer agent on CUSP. It buys AI inference under rules its owner signed: cusp.policy_hash in its registry metadata is the hash of those rules.",
      services: [{ name: "web", endpoint: agentPage(row.agent_key) }, { name: "record", endpoint: `${apiUrl(c)}/v1/agents/${row.agent_key}` }],
      registrations: [{ agentId: row.agent_key, agentRegistry: `solana:${c.env.CLUSTER ?? "devnet"}:${AGENT_REGISTRY_8004_DEVNET}` }],
      active: !row.revoked_at && !row.chain_revoked,
    });
  });
}
