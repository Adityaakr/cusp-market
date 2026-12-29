/**
 * cusp-api: the CUSP gateway on Cloudflare Workers (docs/spec.md section 10).
 *
 * The Worker stays thin (the free plan allows 10 ms of CPU per request): it authenticates, routes and places the
 * hold, then hands the request to the chosen node's ProviderConnection object, which streams the answer and does
 * the receipt checks and billing.
 */
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";

import { isPubkey, issueSession, looksLikeApiKey, makeChallenge, newApiKey, readSession, sha256Hex, signinOrigin, SIGNIN_TTL_SECS, verifySignin } from "./auth/tokens";
import { PrivyVerifier, privyConfig } from "./auth/privy";
import { RefreshingCache, type Later } from "./cache";
import { loadingEta, planView, readPlans, recordShed, updateCapacity } from "./capacity/service";
import { communityModel, communityView, deadlineMs, listCommunity, nameProblem, namedCommunity } from "./catalog/community";
import { DEMAND_WINDOW_MS, MEASURED_WINDOW_MS, providerInsights, type DemandRow } from "./catalog/insights";
import { CATALOG, findModel, type CatalogModel } from "./catalog/models";
import { prepareChat, MAX_BODY_BYTES } from "./chat/prepare";
import { allEndpoints, liveEndpoints, toEndpoint, withoutImpostors, STALE_MS, type EndpointRow } from "./directory/endpoints";
import { publicKeyOf } from "@cusp/sdk/receipt-v1";

import { fees as feesOf, hexSeed, houseProviders, type Env } from "./env";
import { builtinNode } from "./house/workers-ai";
import { handleNodeVouchers, nodeVouchersDeps } from "./payments/node-vouchers";
import { nearestThenPrimary, type Reads } from "./db";
import { ApiError, badRequest, errorResponse, noProvider, notFound, paymentRequired, rateLimited, unauthorized } from "./errors";
import { allowedOrigin, API_CSP, bearerIs, BoundedCache, clientNetwork, playgroundPage, readBody, readJson, SECURITY_HEADERS } from "./http";
import { randomU32, ulid } from "./ids";
import { registerVerifierRoutes } from "./verifier/routes";
import { registerLiveRoutes, totalsOf } from "./live";
import { serveMcp } from "./mcp";
import { checkFaucet, faucetStatus, refreshChangedNodes, registerOnboardingRoutes } from "./onboarding";
import { refreshReferrals, verifierAccounts } from "./referrals/rules";
import { registerReferralRoutes } from "./referrals/routes";
import { runReferralRewards } from "./referrals/job";
import { loadStarters, withStarters } from "./referrals/starters";
import { readTotals, registerNetworkRoutes, speedOf, ttftMedian } from "./network";
import { registerTrafficRoutes, trafficHeader } from "./traffic";
import { DAY_MS, faucetConfig, faucetDecision } from "./faucet";
import { syncRegistry } from "./chain/registry";
import { doorConfigured, frontDoor, paymentEngine } from "./payments/gateway";
import { mintName, paymentMints, primaryMint } from "./payments/mints";
import { associatedTokenAddress, JsonRpc } from "./payments/solana";
import { checkDeposit, DEPOSIT_MAX_MICRO, DEPOSIT_MIN_MICRO, explorerTx, type ParsedTx } from "./deposits";
import { payoutMintOf } from "./payments/ops";
import { RpcError } from "./payments/solana";
import { isFrontDoorRequest } from "./payments/front-door";
import { AUTH_HEADER, parseRequestAuth, verifyRequestAuth } from "./payments/request-auth";
import { CHANNEL_HEADER, isSessionRequest, sessionRequest, type SessionRequest } from "./payments/session-mode";
import type { Hold, HoldResult, KeySpend, SpendCaps } from "./payments/types";
import { RESERVATION_GRACE_MS, reservationId, type Reservation } from "./verifier/probation-cap";
import { loadStandings, usdc, withStanding, type Standings } from "./verifier/standing";
import {
  APPROVAL_HEADER,
  approvalInvalid,
  approvalProblem,
  approvalRequired,
  catalogFor,
  checkModels,
  checkState,
  columnsOf,
  EMPTY_ROW,
  endpointAllowed,
  KEY_HEADERS,
  keyBody,
  keyHeaders,
  leftMicro,
  lift,
  POLICY_COLUMN_LIST,
  POLICY_COLUMNS,
  policyOf,
  policyView,
  requestCapError,
  routingRuleError,
  rowValues,
  withKeyPrice,
  AGENTS_PAGE,
  type KeyBody,
  type KeyPolicy,
  type PolicyRow,
} from "./keys/policy";
import { checkRegistration, RegistrationReader, registryRpc } from "./keys/onchain";
import { channelsOf, ONCHAIN_COLUMNS, onchainView, registerOnchainRoutes, type OnchainRow } from "./keys/onchain-routes";
import { allowanceBody, approvalState, approvalView, approveBody, askOwner, checkAskAbove, closeAnswered, decideApprovals, decideBody, findApproval, listApprovals, raiseAskAbove } from "./keys/approvals";
import { anchorDeps, anchorFor, anchorReceipts, latestAnchors, leafFile } from "./anchor/receipts";
import { AGENT_HEADERS, answerHeaders } from "./agent-headers";
import { registerRoyaltyRoutes } from "./royalty/routes";
import { fundDeps, fundDevVaults } from "./royalty/vaults";
import { registerReceiptRoutes } from "./receipts/verify";
import { buildOpen, buildRequestClose, buildTopUp, channelConfig, ChannelRequestError, readOwnChannel } from "./account-channels";
import { checkFeePayers, feePayerStatus, type FeeEnv } from "./fee-payers";
import type { CuspMeta, ServeInput } from "./node/connection";
import playground from "./playground/playground.html";
import { displayPrice, worstCase } from "./pricing";
import { FANOUT_MIN_BLOCKS, PREFIX_TTL_MS, prefixKeys, promptText, RecentPrefixes, sessionKey, sessionKeyOf, type PrefixKey } from "./routing/prefix";
import { askedModels, AUTO_MODEL, fallbackReason, firstChoices, maxOutputOf, planModels, type ModelChoice } from "./routing/models";
import { effectiveMaxTokens, routeEndpoints, type Endpoint } from "./routing/route";
import { Spans } from "./spans";
import { registerStatsRoutes, statsCron } from "./stats/keeper";
import { recordSignin, walletTypeSchema, type WalletType } from "./stats/wallets";

export { ProviderConnection } from "./node/connection";
export { AccountLedger, ProviderLedger } from "./payments/ledger";
export { PaymentsOps } from "./payments/ops";
export { StatsKeeper } from "./stats/keeper";

/** `agent`: the API key a chat request is paid with, so a refusal of one of its rules goes in its spend log (onError). */
type App = { Bindings: Env; Variables: { account: string; keyHash: string | null; agent?: AgentRef } };
interface AgentRef {
  account: string;
  keyHash: string;
  model: string | null;
}

const app = new Hono<App>();

// Public routes answer any page; account routes only CUSP's own (http.ts allowedOrigin).
app.use("*", async (c, next) => {
  const origin = allowedOrigin(c.req.path, c.req.header("origin"), c.env.SIGNIN_ORIGINS);
  return cors({
    origin: () => origin,
    allowMethods: ["GET", "HEAD", "POST", "PATCH", "DELETE"],
    allowHeaders: ["authorization", "content-type", "x-cusp-approval", "x-cusp-auth", "x-cusp-channel", "x-cusp-session", "x-cusp-voucher", "x-payment", "payment-signature", "mcp-protocol-version"],
    exposeHeaders: ["mcp-protocol-version", "payment-required", "payment-response", "www-authenticate", "x-cusp-charged", "x-cusp-channel", "x-cusp-credit-micro", "cusp-request-id", "cusp-provider", "cusp-model", "cusp-requested-model", "cusp-fallback-reason", "cusp-manifest-root", "cusp-tier", "cusp-cost-micro", ...KEY_HEADERS, ...AGENT_HEADERS],
    maxAge: 600,
  })(c, next);
});

app.use("*", async (c, next) => {
  await next();
  if (c.res.status === 101) return; // a node's WebSocket upgrade: its response cannot be rebuilt
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) c.header(k, v);
  // Answers are live unless a route says how long it may be kept: no browser or proxy may show an old one.
  if (!c.res.headers.has("cache-control")) c.header("cache-control", "no-store");
  if (!c.res.headers.has("content-security-policy")) c.header("content-security-policy", API_CSP);
});

app.onError((err, c) => {
  if (err instanceof ApiError) {
    const agent = c.get("agent");
    if (agent) logRefusal(c, agent, err);
    return errorResponse(err, typeof err.extra.retry_after_s === "number" ? { "retry-after": String(err.extra.retry_after_s) } : {});
  }
  // The Solana RPC refused or failed: payments that need chain (pay-per-request, session channels) wait for it.
  if (err instanceof RpcError) {
    console.error("rpc", err.message);
    return errorResponse(new ApiError(503, "server_error", "chain_unavailable", "payments that need Solana are unavailable right now (the RPC did not answer); use an API key, or retry later", { retry_after_s: 30 }), { "retry-after": "30" });
  }
  console.error("unhandled", err);
  return errorResponse(new ApiError(500, "server_error", "internal", "internal error"));
});

/* ---------- limits (spec section 10: per key, per IP, daily spend cap per account) ---------- */

/** Cloudflare sets `cf-connecting-ip` on every request and a client cannot; it is only missing in local development. */
const clientIp = (c: Context<App>) => clientNetwork(c.req.header("cf-connecting-ip") ?? "local");

/** HMAC of the client's network under the session secret: enough to count sign-ups per network without storing addresses. */
async function ipHash(c: Context<App>): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(c.env.SESSION_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`ip:${clientIp(c)}`)));
  return [...mac.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

app.use("/v1/*", async (c, next) => {
  // A node connection creates an object, so it counts like a write.
  const reads = (c.req.method === "GET" || c.req.method === "HEAD") && c.req.path !== "/v1/node/connect";
  const limiter = c.req.method === "OPTIONS" ? undefined : reads ? c.env.READ_LIMITER : c.env.IP_LIMITER;
  if (limiter && !(await limiter.limit({ key: `ip:${clientIp(c)}` })).success) throw rateLimited();
  await next();
});

const micro = (v: bigint | string) => (Number(v) / 1e6).toFixed(6).replace(/0+$/, "").replace(/\.$/, "");

const servePlayground = (c: Context<App>) => {
  const page = playgroundPage(playground);
  c.header("content-security-policy", page.csp);
  return c.html(page.html);
};

app.get("/playground", servePlayground);

app.get("/", (c) =>
  (c.req.header("accept") ?? "").includes("text/html")
    ? servePlayground(c)
    : c.json({
    name: "CUSP gateway",
    cluster: c.env.CLUSTER ?? "devnet",
    note: "Named verifiers check models off chain; Solana holds identity, stake, evidence and payments.",
    docs: "https://github.com/Adityaakr/cusp-market/blob/main/docs/spec.md",
    openai_base_url: new URL("/v1", c.req.url).toString(),
    playground: new URL("/playground", c.req.url).toString(),
    mcp: new URL("/mcp", c.req.url).toString(),
  }),
);

/* ---------- MCP (src/mcp.ts): the SDK's MCP core over streamable HTTP, against this gateway's own routes ---------- */

app.all("/mcp", (c) => serveMcp(c.req.raw, (r) => app.fetch(r, c.env, c.executionCtx)));

/* ---------- agent spend log (docs/agent-wallets.md) ---------- */

/** Codes written to an agent's log without naming a rule: the account's own limits. */
const LOGGED_CODES = new Set(["daily_spend_cap", "insufficient_balance"]);
/** The same refusal of one key is written at most once in this window per isolate, so a looping agent cannot flood D1. */
const REFUSAL_REPEAT_MS = 2_000;
const recentRefusals = new BoundedCache<true>(10_000);

/** Write a refusal of one of the key's rules (or of the account's limits) to its spend log, after the response. */
function logRefusal(c: Context<App>, agent: AgentRef, err: ApiError): void {
  const rule = typeof err.extra.rule === "string" ? err.extra.rule : null;
  if (!rule && !LOGGED_CODES.has(err.code)) return;
  const seen = `${agent.keyHash}:${err.code}`;
  if (recentRefusals.get(seen)) return;
  recentRefusals.set(seen, true, REFUSAL_REPEAT_MS);
  const needed = typeof err.extra.needed_micro === "string" ? err.extra.needed_micro : null;
  const write = c.env.DB.prepare("INSERT INTO agent_refusals (id, account, key_hash, code, rule, model, needed_micro, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(ulid(), agent.account, agent.keyHash, err.code, rule, agent.model, needed, err.message.slice(0, 600), Date.now())
    .run()
    .catch((e: unknown) => console.error("refusal log", String(e)));
  try {
    c.executionCtx.waitUntil(write);
  } catch {
    /* no execution context (tests): the write runs on its own */
  }
}

/* ---------- auth ---------- */

interface KeyRow {
  account: string;
  prefix: string;
  name: string;
  /** Its spending rules (src/keys/policy.ts). */
  policy: KeyPolicy;
  /** The account's kill switch: unix ms since every key of the account was stopped, or null. */
  stoppedAt: number | null;
  /** The agent's public key once its owner registered it on Solana (src/keys/onchain.ts). */
  agentKey: string | null;
  /** The payment channels that key signs for. */
  channels: string[];
}
/** Keys seen by this isolate; null for one that does not exist. A key revoked or edited elsewhere changes within the lifetime. */
const KEY_CACHE_MS = 30_000;
const keyCache = new RefreshingCache<KeyRow | null>({ ttlMs: KEY_CACHE_MS, refreshMs: KEY_CACHE_MS / 2, max: 10_000 });
/** When a key was last made to change through this isolate. */
let keysChangedAt = 0;
/** A key's rules or state changed: forget what is cached, here at once and in other isolates by KEY_CACHE_MS. */
const keysChanged = () => {
  keysChangedAt = Date.now();
  keyCache.clear();
};
/** Keep work running after the answer is sent. */
const laterOf = (c: Context<App>): Later => (p) => c.executionCtx.waitUntil(p);
/** "Last used" on a key is written at most this often. */
const KEY_USED_MS = 5 * 60_000;

/** A session's account, unless the wallet has signed out since the session was issued. */
async function sessionAccount(c: Context<App>, token: string): Promise<string | null> {
  const s = await readSession(c.env.SESSION_SECRET, token);
  if (!s) return null;
  const row = await c.env.DB.prepare("SELECT sessions_from FROM accounts WHERE id = ?").bind(s.sub).first<{ sessions_from: number | null }>();
  return row?.sessions_from && s.iat < row.sessions_from ? null : s.sub;
}

const bearer = (c: Context<App>) => {
  const h = c.req.header("authorization") ?? "";
  return h.startsWith("Bearer ") ? h.slice(7).trim() : "";
};

/**
 * A key from the database, by its hash or by its agent's public key. A revoked key is not found by its hash; by its
 * public key it is refused, because that key can still sign for a channel.
 */
async function loadKey(c: Context<App>, where: "k.hash = ?" | "k.agent_key = ?", value: string, db: Reads = c.env.DB): Promise<{ hash: string; key: KeyRow } | null> {
  const r = await db.prepare(
    `SELECT k.hash, k.account, k.prefix, k.name, k.last_used_at, k.agent_key, k.revoked_at, (SELECT group_concat(h.channel) FROM agent_channels h WHERE h.key_hash = k.hash) AS channels, ${POLICY_COLUMN_LIST.map((col) => `k.${col}`).join(", ")}, a.agents_stopped_at FROM api_keys k LEFT JOIN accounts a ON a.id = k.account WHERE ${where}`,
  )
    .bind(value)
    .first<PolicyRow & { hash: string; account: string; prefix: string; name: string; last_used_at: number | null; agent_key: string | null; revoked_at: number | null; channels: string | null; agents_stopped_at: number | null }>();
  if (r?.revoked_at && where === "k.agent_key = ?") throw new ApiError(401, "authentication_error", "agent_revoked", "the owner revoked this agent; it cannot be used again", { rule: "revoked" });
  if (!r || r.revoked_at) return null;
  const now = Date.now();
  if ((r.last_used_at ?? 0) < now - KEY_USED_MS) c.executionCtx.waitUntil(c.env.DB.prepare("UPDATE api_keys SET last_used_at = ? WHERE hash = ?").bind(now, r.hash).run());
  return { hash: r.hash, key: { account: r.account, prefix: r.prefix, name: r.name, policy: policyOf(r), stoppedAt: r.agents_stopped_at ?? null, agentKey: r.agent_key, channels: r.channels?.split(",") ?? [] } };
}

/** What the chain says about registered agents, as this isolate last read it. */
const registrations = new RegistrationReader();

/** The key a request runs under, after a registered agent was held to its registration on Solana. */
const heldToChain = (c: Context<App>, hash: string, key: KeyRow): Promise<KeyRow> =>
  checkRegistration(key, {
    reader: registrations,
    rpc: () => registryRpc(c.env, 1),
    fresh: () => keyCache.read(hash, async () => (await loadKey(c, "k.hash = ?", hash))?.key ?? null),
    later: laterOf(c),
  });

/**
 * A request signed by a registered agent's key and paid from its owner's credits: `x-cusp-auth` over the method, path
 * and body with the agent's public key as owner, and no API key. Read from the database every time, so a pause or a
 * revocation needs no cache to expire.
 */
async function authenticateSigned(c: Context<App>, body: string): Promise<{ account: string; keyHash: string; key: KeyRow }> {
  const header = c.req.header(AUTH_HEADER);
  const signer = parseRequestAuth(header)?.signer ?? "";
  const auth = verifyRequestAuth(header, { method: c.req.method, path: new URL(c.req.url).pathname, owner: signer, channel: null, body });
  if (!auth.ok) throw unauthorized(auth.reason);
  const found = await loadKey(c, "k.agent_key = ?", auth.signer);
  if (!found) throw new ApiError(401, "authentication_error", "agent_not_registered", `${auth.signer} is not an active agent registered on Solana; its owner can register it on ${AGENTS_PAGE}`);
  if (!(await ledger(c.env, found.key.account).useNonce(found.key.account, auth.signer, auth.nonce))) throw new ApiError(401, "authentication_error", "replayed", "this x-cusp-auth nonce was already used");
  return { account: found.key.account, keyHash: found.hash, key: found.key };
}

async function authenticate(c: Context<App>): Promise<{ account: string; keyHash: string | null; key: KeyRow | null }> {
  const token = bearer(c);
  if (!token) throw unauthorized();
  if (token.startsWith("v1.")) {
    const account = await sessionAccount(c, token);
    if (!account) throw unauthorized("session expired or invalid; sign in again");
    return { account, keyHash: null, key: null };
  }
  if (!looksLikeApiKey(token)) throw unauthorized();
  const hash = await sha256Hex(token);
  // Just after a key changed here, it is read where the change was written.
  const read = Date.now() < keysChangedAt + KEY_CACHE_MS ? () => loadKey(c, "k.hash = ?", hash) : () => nearestThenPrimary(c.env.DB, (db) => loadKey(c, "k.hash = ?", hash, db));
  const row = await keyCache.get(hash, async () => (await read())?.key ?? null, laterOf(c));
  if (!row) throw unauthorized();
  return { account: row.account, keyHash: hash, key: row };
}

async function session(c: Context<App>): Promise<string> {
  const token = bearer(c);
  const account = token.startsWith("v1.") ? await sessionAccount(c, token) : null;
  if (!account) throw unauthorized("sign in with your wallet first (POST /v1/auth/challenge, /v1/auth/verify)");
  return account;
}

async function requireAdmin(c: Context<App>): Promise<void> {
  if (!(await bearerIs(c.req.header("authorization"), c.env.ADMIN_TOKEN))) throw unauthorized("admin only");
}

function ledger(env: Env, account: string) {
  return env.LEDGER.get(env.LEDGER.idFromName(account));
}

const walletSchema = z.string("wallet must be a Solana public key").refine(isPubkey, "wallet must be a Solana public key");
const verifySchema = z.object({ message: z.string().max(2000), token: z.string().max(200), signature: z.string().max(200), wallet: walletTypeSchema });

app.post("/v1/auth/challenge", async (c) => {
  const body = await readJson(c.req.raw, z.object({ wallet: walletSchema }), "invalid_wallet");
  const origin = signinOrigin(c.req.header("origin"), c.env.SIGNIN_ORIGINS, c.env.SIGNIN_DOMAIN ?? new URL(c.req.url).host);
  return c.json(await makeChallenge(c.env.SESSION_SECRET, body.wallet, origin, c.env.CLUSTER));
});

app.post("/v1/auth/verify", async (c) => {
  const body = await readJson(c.req.raw, verifySchema);
  const r = await verifySignin(c.env.SESSION_SECRET, body);
  if (!r.ok) throw new ApiError(401, "authentication_error", "signin_failed", r.reason);
  const now = Date.now();
  const first = await c.env.DB.prepare("INSERT OR IGNORE INTO signin_nonces (id, at) VALUES (?, ?)").bind(r.id, now).run();
  if (!first.meta.changes) throw new ApiError(401, "authentication_error", "signin_failed", "this challenge was already used; ask for a new one");
  return c.json(await openSession(c, r.wallet, now, body.wallet));
});

const privy = new PrivyVerifier();
const privySchema = z.object({ token: z.string().max(4000), wallet: walletSchema.optional() });

/** Email sign-in: a Privy access token instead of a wallet signature (auth/privy.ts). Same account, same session. */
app.post("/v1/auth/privy", async (c) => {
  const cfg = privyConfig(c.env);
  if (!cfg) throw new ApiError(503, "server_error", "email_signin_off", "This gateway does not take email sign-in. Connect a wallet instead.");
  const body = await readJson(c.req.raw, privySchema);
  const r = await privy.signIn(cfg, body.token, body.wallet);
  // A token from before the account's last sign-out does not open a new session: signing out ends it everywhere.
  const row = await c.env.DB.prepare("SELECT sessions_from FROM accounts WHERE id = ?").bind(r.wallet).first<{ sessions_from: number | null }>();
  if (row?.sessions_from && r.issuedAt * 1000 < row.sessions_from) throw new ApiError(401, "authentication_error", "signin_failed", "this email sign-in was ended; sign in with your email again");
  return c.json(await openSession(c, r.wallet, Date.now(), "email"));
});

/** Opens the account of a wallet that has been proved, creating it with starter credits the first time. */
async function openSession(c: Context<App>, wallet: string, now: number, type: WalletType) {
  const ip = await ipHash(c);
  const created = await c.env.DB.prepare("INSERT OR IGNORE INTO accounts (id, kind, created_at, ip_hash) VALUES (?, 'wallet', ?, ?)").bind(wallet, now, ip).run();
  await recordSignin(c.env.DB, wallet, type, now).catch((e: unknown) => console.log(`wallet type: ${String(e)}`));
  const led = ledger(c.env, wallet);
  let starter: "granted" | "existing" | "limited" = "existing";
  if (created.meta.changes) {
    // Starter credits go to the first few new wallets per network per day, so throwaway wallets cannot drain the house node.
    const n = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM accounts WHERE ip_hash = ? AND created_at > ?").bind(ip, now - 86_400_000).first<{ n: number }>();
    starter = (n?.n ?? 0) <= Number(c.env.STARTER_PER_IP_PER_DAY ?? 3) ? "granted" : "limited";
    if (starter === "granted") await led.grantStarter(wallet, c.env.STARTER_CREDIT_MICRO ?? "2000000");
  }
  const balance = await led.view(wallet);
  const s = await issueSession(c.env.SESSION_SECRET, wallet);
  return { account: wallet, session: s.token, expiresAt: s.expiresAt, balance, starter };
}

/** Sign out everywhere: every session of this wallet issued before now stops working. API keys are not touched. */
app.post("/v1/auth/signout", async (c) => {
  const account = await session(c);
  await c.env.DB.prepare("UPDATE accounts SET sessions_from = ? WHERE id = ?").bind(Date.now(), account).run();
  return c.json({ signed_out: account });
});

/* ---------- keys and account ---------- */

/** How the ledger names a key: enough of its hash to be unique in one account. */
const ledgerKey = (hash: string) => hash.slice(0, 16);

const plus = (a: KeySpend, b: KeySpend): KeySpend => ({ todayMicro: (BigInt(a.todayMicro) + BigInt(b.todayMicro)).toString(), totalMicro: (BigInt(a.totalMicro) + BigInt(b.totalMicro)).toString(), heldMicro: (BigInt(a.heldMicro) + BigInt(b.heldMicro)).toString(), ...(a.allowance ? { allowance: a.allowance } : {}) });

/** What an agent's key spent on the channels it signs for. */
async function channelSpend(env: Env, hash: string, channels: string[]): Promise<KeySpend> {
  const id = ledgerKey(hash);
  const each = await Promise.all(channels.map(async (ch) => (await env.LEDGER.get(env.LEDGER.idFromName(`chan:${ch}`)).keySpend(ch, [id], `chan:${ch}`))[id]!));
  return each.reduce<KeySpend>(plus, { todayMicro: "0", totalMicro: "0", heldMicro: "0" });
}

/** What each key spent today and in total, by hash, from credits and from the channels it signs for. */
async function keySpends(env: Env, account: string, hashes: string[]): Promise<Map<string, KeySpend>> {
  const [credits, channels] = await Promise.all([creditSpends(env, account, hashes), channelsOf(env.DB, hashes)]);
  return new Map(await Promise.all([...credits].map(async ([h, s]) => [h, plus(s, await channelSpend(env, h, channels.filter((x) => x.key_hash === h).map((x) => x.channel)))] as const)));
}

/** What each key spent of the account's credits. Totals from before the ledger kept them are read from the records once. */
async function creditSpends(env: Env, account: string, hashes: string[]): Promise<Map<string, KeySpend>> {
  if (!hashes.length) return new Map();
  const led = ledger(env, account);
  const ids = hashes.map(ledgerKey);
  let spent = await led.keySpend(account, ids);
  const partial = hashes.filter((h) => !spent[ledgerKey(h)]!.whole);
  if (partial.length) {
    const { results } = await env.DB.prepare(`SELECT key_hash, SUM(CAST(billed_micro AS INTEGER)) AS micro FROM requests WHERE account = ? AND key_hash IN (${partial.map(() => "?").join(", ")}) GROUP BY key_hash`)
      .bind(account, ...partial)
      .all<{ key_hash: string; micro: number }>();
    await led.seedKeys(account, Object.fromEntries(partial.map((h) => [ledgerKey(h), String(results.find((r) => r.key_hash === h)?.micro ?? 0)])));
    spent = await led.keySpend(account, ids);
  }
  return new Map(hashes.map((h) => [h, spent[ledgerKey(h)]!]));
}

const spendView = (p: KeyPolicy, s: KeySpend) => ({
  spent_today_micro: s.todayMicro,
  spent_total_micro: s.totalMicro,
  daily_left_micro: leftMicro(p.dailyCapMicro, BigInt(s.todayMicro) + BigInt(s.heldMicro)),
  total_left_micro: leftMicro(p.totalCapMicro, BigInt(s.totalMicro) + BigInt(s.heldMicro)),
  // What the owner lets it spend for a while without asking them; null when none is running.
  allowance: s.allowance ? { amount_micro: s.allowance.amountMicro, used_micro: s.allowance.usedMicro, left_micro: s.allowance.leftMicro, created_at: s.allowance.createdAt, expires_at: s.allowance.expiresAt } : null,
});

type KeyListRow = PolicyRow & OnchainRow & { hash: string; prefix: string; name: string; created_at: number; revoked_at: number | null; last_used_at: number | null };

async function keyViews(env: Env, account: string, rows: KeyListRow[]) {
  const live = rows.filter((r) => !r.revoked_at).map((r) => r.hash);
  const [spent, refused, channels] = await Promise.all([keySpends(env, account, live), refusalsToday(env, account), channelsOf(env.DB, rows.filter((r) => r.agent_key).map((r) => r.hash))]);
  const onchain = await Promise.all(rows.map((r) => onchainView(env, r, channels.filter((x) => x.key_hash === r.hash))));
  return rows.map((r, i) => {
    const policy = policyOf(r);
    const s = spent.get(r.hash);
    // The hash stays here: it is what the gateway looks a key up by.
    return { prefix: r.prefix, name: r.name, created_at: r.created_at, revoked_at: r.revoked_at, last_used_at: r.last_used_at, ...policyView(policy), ...(s ? spendView(policy, s) : {}), refusals_today: refused.get(r.hash) ?? 0, onchain: onchain[i] };
  });
}

/** How many refusals each key of the account had since 00:00 UTC. */
async function refusalsToday(env: Env, account: string): Promise<Map<string, number>> {
  const day = new Date();
  day.setUTCHours(0, 0, 0, 0);
  const { results } = await env.DB.prepare("SELECT key_hash, COUNT(*) AS n FROM agent_refusals WHERE account = ? AND created_at >= ? GROUP BY key_hash").bind(account, day.getTime()).all<{ key_hash: string; n: number }>();
  return new Map(results.map((r) => [r.key_hash, r.n]));
}

const stoppedAt = async (env: Env, account: string) => (await env.DB.prepare("SELECT agents_stopped_at FROM accounts WHERE id = ?").bind(account).first<{ agents_stopped_at: number | null }>())?.agents_stopped_at ?? null;

const KEY_SELECT = `SELECT hash, prefix, name, created_at, revoked_at, last_used_at, ${ONCHAIN_COLUMNS}, ${POLICY_COLUMNS} FROM api_keys`;

app.get("/v1/keys", async (c) => {
  const account = await session(c);
  const { results } = await c.env.DB.prepare(`${KEY_SELECT} WHERE account = ? ORDER BY created_at DESC`).bind(account).all<KeyListRow>();
  const [data, stopped] = await Promise.all([keyViews(c.env, account, results), stoppedAt(c.env, account)]);
  return c.json({ data, agents_stopped_at: stopped });
});

/** The body of a key. A community model it allows must exist; `keyBody` checked the rest. */
async function readKeyBody(c: Context<App>): Promise<KeyBody> {
  const body = await readJson(c.req.raw, keyBody);
  const own = body.allowed_models?.filter((id) => !findModel(id)) ?? [];
  const found = await namedCommunity(c.env.DB, own, () => false, 64);
  const not = own.find((id) => !found.has(id));
  if (not) throw badRequest("invalid_body", `allowed_models: unknown model ${not}; see GET /v1/models`);
  return body;
}

app.post("/v1/keys", async (c) => {
  const account = await session(c);
  const body = await readKeyBody(c);
  const name = body.name?.slice(0, 64) || "default";
  const count = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM api_keys WHERE account = ? AND revoked_at IS NULL").bind(account).first<{ n: number }>();
  if ((count?.n ?? 0) >= 20) throw badRequest("too_many_keys", "revoke a key before creating more than 20");
  const key = newApiKey();
  const prefix = key.slice(0, 14);
  const hash = await sha256Hex(key);
  const row: PolicyRow = { ...EMPTY_ROW, ...columnsOf(body) };
  await c.env.DB.prepare(`INSERT INTO api_keys (hash, account, name, prefix, created_at, ${POLICY_COLUMNS}) VALUES (?, ?, ?, ?, ?, ${POLICY_COLUMN_LIST.map(() => "?").join(", ")})`)
    .bind(hash, account, name, prefix, Date.now(), ...rowValues(row))
    .run();
  // A new key has no earlier spend to look up. One created paused is paused in the ledger too.
  const led = ledger(c.env, account);
  c.executionCtx.waitUntil(led.seedKeys(account, { [ledgerKey(hash)]: "0" }).then(() => (row.paused_at ? led.setKeyState(account, ledgerKey(hash), { pausedAt: row.paused_at }) : undefined)));
  return c.json({ key, prefix, name, ...policyView(policyOf(row)), note: "Shown once. Store it now." }, 201);
});

/** Change a key's name or rules. A field left out stays; null clears it. Other isolates follow within KEY_CACHE_MS. */
app.patch("/v1/keys/:prefix", async (c) => {
  const account = await session(c);
  const body = await readKeyBody(c);
  const cols = columnsOf(body);
  const set: [string, string | number | null][] = [...(body.name ? [["name", body.name.slice(0, 64)] as [string, string]] : []), ...(Object.entries(cols) as [string, string | number | null][])];
  if (!set.length) throw badRequest("invalid_body", `nothing to change: send name, paused or one of ${POLICY_COLUMN_LIST.filter((k) => k !== "paused_at").join(", ")}`);
  const r = await c.env.DB.prepare(`UPDATE api_keys SET ${set.map(([k]) => `${k} = ?`).join(", ")} WHERE account = ? AND prefix = ? AND revoked_at IS NULL`).bind(...set.map(([, v]) => v), account, c.req.param("prefix")).run();
  keysChanged();
  if (!r.meta.changes) throw notFound("key_not_found", "no active key with that prefix");
  const row = await c.env.DB.prepare(`${KEY_SELECT} WHERE account = ? AND prefix = ? AND revoked_at IS NULL`).bind(account, c.req.param("prefix")).first<KeyListRow>();
  if (!row) throw notFound("key_not_found", "no active key with that prefix");
  // A pause or resume reaches the ledger object before this answers, so the agent's next request sees it.
  if ("paused_at" in cols) await ledger(c.env, account).setKeyState(account, ledgerKey(row.hash), { pausedAt: cols.paused_at ?? null });
  return c.json((await keyViews(c.env, account, [row]))[0]);
});

app.delete("/v1/keys/:prefix", async (c) => {
  const account = await session(c);
  const now = Date.now();
  const k = await c.env.DB.prepare("SELECT hash FROM api_keys WHERE account = ? AND prefix = ? AND revoked_at IS NULL").bind(account, c.req.param("prefix")).first<{ hash: string }>();
  const r = await c.env.DB.prepare("UPDATE api_keys SET revoked_at = ? WHERE account = ? AND prefix = ? AND revoked_at IS NULL").bind(now, account, c.req.param("prefix")).run();
  keysChanged();
  if (!r.meta.changes || !k) throw notFound("key_not_found", "no active key with that prefix");
  // The kill reaches the ledger object at once: requests on isolates that still cache the key are refused at the hold.
  await ledger(c.env, account).setKeyState(account, ledgerKey(k.hash), { revokedAt: now });
  return c.json({ revoked: c.req.param("prefix") });
});

registerOnchainRoutes(app, {
  session,
  reader: registrations,
  changed: keysChanged,
  view: async (env, account, prefix) => {
    const row = await env.DB.prepare(`${KEY_SELECT} WHERE account = ? AND prefix = ?`).bind(account, prefix).first<KeyListRow>();
    return row ? (await keyViews(env, account, [row]))[0] : null;
  },
  spend: async (env, account, hash) => (await keySpends(env, account, [hash])).get(hash)!,
});

/**
 * Let an agent spend up to an amount for a while on requests above its ask-above amount, without asking. The ledger
 * object keeps it, where holds are serialised; its caps still bind. A new one replaces the one running.
 */
async function setAllowance(c: Context<App>, body: z.infer<typeof allowanceBody> | null) {
  const account = await session(c);
  const row = await c.env.DB.prepare(`${KEY_SELECT} WHERE account = ? AND prefix = ? AND revoked_at IS NULL`).bind(account, c.req.param("prefix")).first<KeyListRow>();
  if (!row) throw notFound("key_not_found", "no active key with that prefix");
  if (body && !row.approval_above_micro) throw badRequest("no_ask_above", "this agent never asks for approval, so an allowance would change nothing; set approval_above_micro first");
  const now = Date.now();
  await ledger(c.env, account).setKeyState(account, ledgerKey(row.hash), { allowance: body && { id: ulid(), amountMicro: BigInt(body.amount_micro).toString(), usedMicro: "0", createdAt: now, expiresAt: now + body.minutes * 60_000 } });
  return c.json((await keyViews(c.env, account, [row]))[0]);
}
app.post("/v1/keys/:prefix/allowance", async (c) => setAllowance(c, await readJson(c.req.raw, allowanceBody)));
app.delete("/v1/keys/:prefix/allowance", (c) => setAllowance(c, null));

/* ---------- agent wallets: spend log, kill switch, approvals (docs/agent-wallets.md) ---------- */

const pageLimit = (c: Context<App>) => {
  const n = z.coerce.number().int().min(1).max(200).default(50).safeParse(c.req.query("limit"));
  if (!n.success) throw badRequest("invalid_parameter", "limit must be a whole number from 1 to 200");
  return n.data;
};

/** One agent's spend log: its requests with receipts, its refusals and its approvals, newest first. Revoked keys too. */
app.get("/v1/keys/:prefix/activity", async (c) => {
  const account = await session(c);
  const limit = pageLimit(c);
  const k = await c.env.DB.prepare(`${KEY_SELECT} WHERE account = ? AND prefix = ?`).bind(account, c.req.param("prefix")).first<KeyListRow>();
  if (!k) throw notFound("key_not_found", "no key with that prefix");
  const [requests, refusals, approvals, view] = await Promise.all([
    c.env.DB.prepare("SELECT id, created_at, model, provider, status, billed_micro, prompt_tokens, completion_tokens, tier, receipt_hash, error FROM requests WHERE key_hash = ? ORDER BY created_at DESC LIMIT ?").bind(k.hash, limit).all(),
    c.env.DB.prepare("SELECT id, created_at, code, rule, model, needed_micro, message FROM agent_refusals WHERE key_hash = ? AND account = ? ORDER BY created_at DESC LIMIT ?").bind(k.hash, account, limit).all(),
    c.env.DB.prepare("SELECT id, created_at, status, model, needed_micro, decided_at, used_at, expires_at FROM agent_approvals WHERE key_hash = ? AND account = ? ORDER BY created_at DESC LIMIT ?").bind(k.hash, account, limit).all<{ status: string; needed_micro: string; used_at: number | null; expires_at: number }>(),
    keyViews(c.env, account, [k]),
  ]);
  const now = Date.now();
  const key = view[0]!;
  const rules = { askAboveMicro: k.approval_above_micro ?? null, allowanceLeftMicro: "allowance" in key ? key.allowance?.left_micro : null };
  return c.json({ key, requests: requests.results, refusals: refusals.results, approvals: approvals.results.map((a) => ({ ...a, ...approvalState(a, rules, now) })) });
});

/** The account's kill switch: every key stops at once (the ledger object refuses their holds), until resumed. */
async function setStopped(c: Context<App>, on: boolean) {
  const account = await session(c);
  const at = on ? Date.now() : null;
  await c.env.DB.prepare("UPDATE accounts SET agents_stopped_at = ? WHERE id = ?").bind(at, account).run();
  keysChanged();
  await ledger(c.env, account).setKeyState(account, "*", { stoppedAt: at });
  return c.json({ account, agents_stopped_at: at });
}
app.post("/v1/agents/stop", (c) => setStopped(c, true));
app.post("/v1/agents/resume", (c) => setStopped(c, false));

/** What is left of the allowance of each of these keys, by hash; only keys with one running. */
async function allowancesLeft(env: Env, account: string, hashes: string[]): Promise<Map<string, string>> {
  if (!hashes.length) return new Map();
  const spend = await ledger(env, account).keySpend(account, hashes.map(ledgerKey));
  return new Map(hashes.flatMap((h) => (spend[ledgerKey(h)]?.allowance ? [[h, spend[ledgerKey(h)]!.allowance!.leftMicro] as const] : [])));
}

/** The owner's approval requests; `?status=pending` for the ones that still need them. */
app.get("/v1/approvals", async (c) => {
  const account = await session(c);
  const now = Date.now();
  const pending = c.req.query("status") === "pending";
  const rows = await listApprovals(c.env.DB, account, pending, pageLimit(c), now);
  const left = await allowancesLeft(c.env, account, [...new Set(rows.filter((a) => a.status === "pending" && a.expires_at > now && !a.revoked_at).map((a) => a.key_hash))]);
  const data = rows.map((a) => approvalView(a, now, left.get(a.key_hash)));
  return c.json({ data: pending ? data.filter((a) => a.status === "pending") : data });
});

/** One approval: for its owner (wallet session), or for the agent key that asked for it, which polls it. */
app.get("/v1/approvals/:id", async (c) => {
  const { account, keyHash } = await authenticate(c);
  const a = await findApproval(c.env.DB, account, c.req.param("id"));
  if (!a || (keyHash && a.key_hash !== keyHash)) throw notFound("approval_not_found", "no approval with that id for this key");
  const left = a.status === "pending" ? await allowancesLeft(c.env, account, [a.key_hash]) : null;
  return c.json(approvalView(a, Date.now(), left?.get(a.key_hash)));
});

/** Decide several at once, by id. One that was already decided or ran out is skipped, with the state it is in. */
app.post("/v1/approvals/decide", async (c) => {
  const account = await session(c);
  const { decision, ids } = await readJson(c.req.raw, decideBody);
  const now = Date.now();
  const decided = await decideApprovals(c.env.DB, account, ids, decision, now);
  const skipped = await Promise.all(
    ids.filter((id) => !decided.includes(id)).map(async (id) => {
      const a = await findApproval(c.env.DB, account, id);
      return a ? { id, ...approvalState(a, { askAboveMicro: a.ask_above }, now) } : { id, status: "unknown", reason: "unknown_approval" };
    }),
  );
  return c.json({ decision, decided, skipped });
});

/** Decide one. Approving may also raise the agent's ask-above amount (`ask_above_micro`), so similar requests stop asking. */
async function decide(c: Context<App>, decision: "approve" | "deny", askAbove?: string) {
  const account = await session(c);
  const now = Date.now();
  const id = c.req.param("id")!;
  const asked = await findApproval(c.env.DB, account, id);
  if (!asked) throw notFound("approval_not_found", "no approval with that id");
  // Before anything is decided, so a refusal leaves the request waiting.
  if (askAbove) checkAskAbove(asked, askAbove);
  if (!(await decideApprovals(c.env.DB, account, [id], decision, now)).length) {
    const { status } = approvalView((await findApproval(c.env.DB, account, id)) ?? asked, now);
    throw new ApiError(409, "invalid_request_error", "approval_decided", `this approval is ${status} and can no longer be ${decision === "approve" ? "approved" : "denied"}`, { status });
  }
  const raised = askAbove ? await raiseAskAbove(c.env.DB, account, asked.key_hash, BigInt(askAbove).toString()) : null;
  if (raised) keysChanged();
  return c.json({ ...approvalView((await findApproval(c.env.DB, account, id))!, now), ...(askAbove ? { ask_above: raised } : {}) });
}
app.post("/v1/approvals/:id/approve", async (c) => decide(c, "approve", (await readJson(c.req.raw, approveBody)).ask_above_micro));
app.post("/v1/approvals/:id/deny", (c) => decide(c, "deny"));

/* ---------- credit top-ups (src/deposits.ts) ---------- */

type DepositEnv = Env & { PAYMENTS_VAULT?: string; SOLANA_RPC_URL?: string };

/** Where to send a top-up: the vault and its token account for each accepted mint. */
app.get("/v1/credits/deposit", (c) => {
  const e = c.env as DepositEnv;
  if (!e.PAYMENTS_VAULT || !e.SOLANA_RPC_URL) throw new ApiError(503, "server_error", "deposits_unavailable", "top-ups are not configured on this gateway");
  const vault = e.PAYMENTS_VAULT;
  return c.json({
    address: vault,
    cluster: c.env.CLUSTER ?? "devnet",
    mints: paymentMints(c.env).map((mint) => ({ mint, name: mintName(mint), decimals: 6, tokenAccount: associatedTokenAddress(mint, vault) })),
    minMicro: DEPOSIT_MIN_MICRO.toString(),
    maxMicro: DEPOSIT_MAX_MICRO.toString(),
  });
});

/** Credit a confirmed top-up transfer to the signed-in account, once per signature. */
app.post("/v1/credits/deposit", async (c) => {
  const { account } = await authenticate(c);
  const e = c.env as DepositEnv;
  if (!e.PAYMENTS_VAULT || !e.SOLANA_RPC_URL) throw new ApiError(503, "server_error", "deposits_unavailable", "top-ups are not configured on this gateway");
  const body = z.object({ signature: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{64,90}$/) }).safeParse(await c.req.json().catch(() => null));
  if (!body.success) throw badRequest("invalid_parameter", "signature must be a base58 transaction signature");
  const { signature } = body.data;
  const cluster = c.env.CLUSTER ?? "devnet";
  const reply = async (row: { mint: string; amount_micro: string }, duplicate: boolean) =>
    c.json({ account, signature, mint: row.mint, mintName: mintName(row.mint), creditedMicro: row.amount_micro, balance: await ledger(c.env, account).view(account), explorer: explorerTx(signature, cluster), duplicate });
  const seen = await c.env.DB.prepare("SELECT account, mint, amount_micro, credited_at FROM deposits WHERE signature = ?").bind(signature).first<{ account: string; mint: string; amount_micro: string; credited_at: number | null }>();
  if (seen && seen.account !== account) throw new ApiError(409, "invalid_request_error", "deposit_used", "this transfer was already credited to another account");
  if (!seen) {
    const tx = await new JsonRpc(e.SOLANA_RPC_URL).call<ParsedTx | null>("getTransaction", [signature, { encoding: "jsonParsed", commitment: "confirmed", maxSupportedTransactionVersion: 0 }]);
    if (!tx) throw new ApiError(409, "invalid_request_error", "deposit_pending", "the transfer is not confirmed yet; retry in a few seconds", { retry_at: Date.now() + 2000 });
    const v = checkDeposit(tx, { account, vault: e.PAYMENTS_VAULT, mints: paymentMints(c.env), nowMs: Date.now() });
    if (!v.ok) throw badRequest(v.code, v.message);
    await c.env.DB.prepare("INSERT OR IGNORE INTO deposits (signature, account, mint, amount_micro, slot, block_time, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(signature, account, v.mint, v.amountMicro.toString(), v.slot, v.blockTime, Date.now()).run();
  }
  const row = (await c.env.DB.prepare("SELECT account, mint, amount_micro, credited_at FROM deposits WHERE signature = ?").bind(signature).first<{ account: string; mint: string; amount_micro: string; credited_at: number | null }>())!;
  if (row.account !== account) throw new ApiError(409, "invalid_request_error", "deposit_used", "this transfer was already credited to another account");
  // credited_at is the claim: only one request credits a deposit, even when two race.
  const claim = await c.env.DB.prepare("UPDATE deposits SET credited_at = ? WHERE signature = ? AND credited_at IS NULL").bind(Date.now(), signature).run();
  if (!claim.meta.changes) return reply(row, true);
  try {
    await ledger(c.env, account).addCredits(account, row.amount_micro);
  } catch (err) {
    await c.env.DB.prepare("UPDATE deposits SET credited_at = NULL WHERE signature = ?").bind(signature).run();
    throw err;
  }
  return reply(row, false);
});

/** The account's top-ups, newest first. */
app.get("/v1/account/deposits", async (c) => {
  const { account } = await authenticate(c);
  const cluster = c.env.CLUSTER ?? "devnet";
  const { results } = await c.env.DB.prepare("SELECT signature, mint, amount_micro, slot, block_time, created_at, credited_at FROM deposits WHERE account = ? ORDER BY created_at DESC LIMIT 100").bind(account).all<{ signature: string; mint: string; amount_micro: string; slot: number; block_time: number | null; created_at: number; credited_at: number | null }>();
  return c.json({ data: results.map((r) => ({ kind: "deposit", ...r, mint_name: mintName(r.mint), credited: r.credited_at !== null, explorer: explorerTx(r.signature, cluster) })) });
});

/** Daily credits for a signed-in wallet that has run out (src/faucet.ts holds the limits). */
app.post("/v1/credits/faucet", async (c) => {
  const account = await session(c);
  const cfg = faucetConfig(c.env);
  const now = Date.now();
  const ip = await ipHash(c);
  const led = ledger(c.env, account);
  const [view, last, net, given] = await Promise.all([
    led.view(account),
    c.env.DB.prepare("SELECT MAX(at) AS at FROM faucet_claims WHERE account = ?").bind(account).first<{ at: number | null }>(),
    c.env.DB.prepare("SELECT COUNT(*) AS n FROM faucet_claims WHERE ip_hash = ? AND at > ?").bind(ip, now - DAY_MS).first<{ n: number }>(),
    c.env.DB.prepare("SELECT COALESCE(SUM(CAST(amount_micro AS INTEGER)), 0) AS m FROM faucet_claims WHERE at > ?").bind(now - DAY_MS).first<{ m: number }>(),
  ]);
  const available = BigInt(view.creditsMicro) - BigInt(view.heldMicro);
  const d = faucetDecision({ availableMicro: available > 0n ? available : 0n, lastClaimAt: last?.at ?? null, networkClaims: net?.n ?? 0, givenTodayMicro: BigInt(Math.floor(given?.m ?? 0)), now }, cfg);
  if (!d.ok) throw new ApiError(429, "rate_limit_error", d.code, d.message, d.retryAt ? { retry_at: d.retryAt } : {});
  // One claim per wallet per day even when two requests race: the insert only lands if no claim is newer than a day.
  const ins = await c.env.DB.prepare("INSERT INTO faucet_claims (account, at, ip_hash, amount_micro) SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM faucet_claims WHERE account = ? AND at > ?)").bind(account, now, ip, d.amountMicro.toString(), account, now - DAY_MS).run();
  if (!ins.meta.changes) throw new ApiError(429, "rate_limit_error", "faucet_wallet_limit", "this wallet claimed credits in the last 24 hours", { retry_at: now + DAY_MS });
  const balance = await led.addCredits(account, d.amountMicro.toString());
  return c.json({ account, grantedMicro: d.amountMicro.toString(), balance, nextClaimAt: now + DAY_MS });
});

app.get("/v1/account", async (c) => {
  const { account, keyHash, key } = await authenticate(c);
  const spent = keyHash && key ? (await keySpends(c.env, account, [keyHash])).get(keyHash)! : null;
  // With an API key, its own rules and what is left under them, so an agent can see its limits.
  const own = key && spent ? { key: { prefix: key.prefix, name: key.name, ...policyView(key.policy), ...spendView(key.policy, spent), agents_stopped_at: key.stoppedAt } } : {};
  return c.json({ account, balance: await ledger(c.env, account).view(account), mode: "credits", cluster: c.env.CLUSTER ?? "devnet", ...own });
});

app.get("/v1/account/usage", async (c) => {
  const { account } = await authenticate(c);
  // SQLite reads a negative LIMIT as no limit at all.
  const page = z.object({ limit: z.coerce.number().int().min(1).transform((n) => Math.min(200, n)).default(50), before: z.coerce.number().int().min(0).optional() }).safeParse({ limit: c.req.query("limit"), before: c.req.query("before") });
  if (!page.success) throw badRequest("invalid_parameter", "limit and before must be whole numbers");
  const { limit, before = Date.now() + 1 } = page.data;
  const { results } = await c.env.DB.prepare(
    "SELECT id, provider, model, status, billed_micro, prompt_tokens, completion_tokens, cached_tokens, ttft_ms, latency_ms, tier, receipt_hash, error, created_at FROM requests WHERE account = ? AND created_at < ? ORDER BY created_at DESC LIMIT ?",
  )
    .bind(account, before, limit)
    .all();
  return c.json({ data: results });
});

/**
 * The signed-in wallet's leg-2 payout mint, as a provider authority: CUSP test USDC (the default) or Circle USDC. A
 * change takes effect from the provider's next payout channel; the open one keeps its mint until it closes.
 */
async function payoutView(env: Env, account: string) {
  const known =
    houseProviders(env).some((h) => h.provider === account) ||
    (await env.DB.prepare("SELECT 1 FROM chain_providers WHERE provider = ?").bind(account).first()) !== null;
  const chosen = await payoutMintOf(env.DB, account);
  const mints = paymentMints(env);
  return { provider: account, isProvider: known, mint: chosen ?? primaryMint(env), default: primaryMint(env), mints: mints.map((m) => ({ mint: m, name: mintName(m) })) };
}

app.get("/v1/account/payout", async (c) => {
  const { account } = await authenticate(c);
  return c.json(await payoutView(c.env, account));
});

app.post("/v1/account/payout", async (c) => {
  const { account, keyHash } = await authenticate(c);
  if (keyHash) throw new ApiError(403, "authentication_error", "session_required", "sign in with the provider wallet to change its payout mint");
  const body = z.object({ mint: z.string() }).safeParse(await c.req.json().catch(() => null));
  if (!body.success) throw badRequest("invalid_parameter", "mint is required");
  if (!paymentMints(c.env).includes(body.data.mint)) throw badRequest("invalid_mint", `mint must be one of ${paymentMints(c.env).join(", ")}`);
  const view = await payoutView(c.env, account);
  if (!view.isProvider) throw new ApiError(404, "not_found_error", "not_a_provider", "this wallet is not a registered provider authority");
  await c.env.DB.prepare("INSERT INTO provider_payout (provider, mint, updated_at) VALUES (?, ?, ?) ON CONFLICT(provider) DO UPDATE SET mint = excluded.mint, updated_at = excluded.updated_at").bind(account, body.data.mint, Date.now()).run();
  return c.json({ ...view, mint: body.data.mint });
});

/* ---------- the account's leg-1 payment channel (account-channels.ts) ---------- */

const channelErrorType = { 400: "invalid_request_error", 404: "not_found_error", 409: "invalid_request_error", 503: "server_error" } as const;

/** Run a channel route: leg-1 payments configured, the body read, and ChannelRequestError as the API's error shape. */
async function channelRoute(c: Context<App>, run: (a: { account: string; body: Record<string, unknown>; cfg: NonNullable<ReturnType<typeof channelConfig>>; rpc: JsonRpc }) => Promise<Response>): Promise<Response> {
  const { account } = await authenticate(c);
  const cfg = channelConfig(c.env);
  if (!cfg) throw new ApiError(503, "server_error", "channels_unavailable", "payment channels are not enabled on this gateway");
  const raw = (await c.req.json().catch(() => ({}))) as unknown;
  const body = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  try {
    return await run({ account, body, cfg, rpc: new JsonRpc((c.env as { SOLANA_RPC_URL?: string }).SOLANA_RPC_URL!) });
  } catch (e) {
    if (e instanceof ChannelRequestError) throw new ApiError(e.status, channelErrorType[e.status], e.code, e.message);
    throw e;
  }
}

/** The account's attached channel, when the body names none. */
async function ownChannelOf(env: Env, account: string, body: Record<string, unknown>): Promise<string> {
  if (typeof body.channel === "string" && body.channel) return body.channel;
  const view = await ledger(env, account).view(account);
  const ch = (view as { channel?: { address: string } | null }).channel;
  if (!ch) throw new ApiError(404, "not_found_error", "no_channel", "this account has no channel attached: open one, or name it with channel");
  return ch.address;
}

/**
 * Open: without `channel`, an unsigned `open` for the wallet (operator mode, or session mode with `signer`). With
 * `channel`, attach that channel (operator mode) or check it (session mode) once it is on chain; again after a top-up
 * to refresh the deposit.
 */
app.post("/v1/account/channel/open", (c) =>
  channelRoute(c, async ({ account, body, cfg, rpc }) => {
    if (body.channel === undefined) return c.json(await buildOpen(cfg, rpc, account, body));
    const { info, mode } = await readOwnChannel(cfg, rpc, account, String(body.channel));
    if (mode === "session") return c.json({ channel: info.address, mode, attached: false, depositMicro: info.depositMicro, detail: "session-mode channel admitted: send requests with x-cusp-channel, x-cusp-voucher and x-cusp-auth" });
    const r = await ledger(c.env, account).attachChannel(account, info);
    if (!r.ok) throw new ApiError(409, "invalid_request_error", "channel_refused", r.reason);
    return c.json({ channel: info.address, mode, attached: true, depositMicro: info.depositMicro, settledMicro: info.settledMicro, balance: await ledger(c.env, account).view(account) });
  }),
);

/** Top-up: an unsigned `top_up` for the wallet; then POST open { channel } refreshes the deposit. */
app.post("/v1/account/channel/topup", (c) => channelRoute(c, async ({ account, body, cfg, rpc }) => c.json(await buildTopUp(cfg, rpc, account, await ownChannelOf(c.env, account, body), body.amountMicro))));

/**
 * Close: CUSP settles what was billed and closes the channel now (`settle_and_seal`, then `distribute`, which returns
 * the rest of the deposit to the wallet). A channel CUSP does not track gets the wallet's own `request_close` instead.
 */
app.post("/v1/account/channel/close", (c) =>
  channelRoute(c, async ({ account, body, cfg, rpc }) => {
    const channel = await ownChannelOf(c.env, account, body);
    const acct = await rpc.getAccountInfo(channel);
    if (!acct) throw new ApiError(404, "not_found_error", "channel_not_found", `channel ${channel} is not on chain`);
    const { decodeChannel } = await import("./payments/channels");
    const ch = decodeChannel(acct.data);
    if (ch.payer !== account) throw new ApiError(409, "invalid_request_error", "not_your_channel", "this channel was opened by another wallet");
    const ops = (c.env as { PAYMENTS_OPS?: DurableObjectNamespace }).PAYMENTS_OPS;
    const stub = ops ? (ops.get(ops.idFromName("ops")) as unknown as { closeChannel(ch: string): Promise<{ ok: true; events: unknown[] } | { ok: false; reason: string }> }) : null;
    const r = stub ? await stub.closeChannel(channel) : { ok: false as const, reason: "settlement is not configured" };
    if (r.ok) return c.json({ channel, closed: true, by: "cusp", events: r.events });
    if (/not tracked/.test(r.reason)) return c.json({ channel, closed: false, by: "wallet", detail: "CUSP does not track this channel: sign this request_close, then seal and withdraw after the grace period", ...(await buildRequestClose(cfg, rpc, account, channel)) });
    throw new ApiError(409, "invalid_request_error", "close_failed", r.reason);
  }),
);

/* ---------- catalogue ---------- */

/** The measured speed of the live endpoint that finishes a 200-token answer first; null while none has been measured. */
function fastest(eps: Endpoint[]): { ttft_p50_ms: number; tps_p50: number } | null {
  const timed = eps.flatMap((e) => (e.ttftP50Ms !== null && e.tpsP50 ? [{ ttft_p50_ms: e.ttftP50Ms, tps_p50: e.tpsP50 }] : []));
  const ms = (x: (typeof timed)[number]) => x.ttft_p50_ms + 200_000 / x.tps_p50;
  return timed.length ? timed.reduce((a, b) => (ms(b) < ms(a) ? b : a)) : null;
}

app.get("/v1/models", async (c) => {
  const rows = await allEndpoints(c.env.DB);
  const now = Date.now();
  const f = feesOf(c.env);
  const up = rows.filter((r) => r.routable && now - r.last_seen < STALE_MS);
  const live = up.filter((r) => findModel(r.model)).map(toEndpoint);
  const offeredBy = (eps: ReturnType<typeof toEndpoint>[]) => {
    const shown = eps.map((e) => displayPrice(e.price, f));
    const min = (xs: bigint[]) => (xs.length ? xs.reduce((a, b) => (b < a ? b : a)) : null);
    return {
      endpoints: eps.length,
      pricing: { prompt: min(shown.map((s) => s.prompt)) === null ? null : micro(min(shown.map((s) => s.prompt))!), completion: min(shown.map((s) => s.completion)) === null ? null : micro(min(shown.map((s) => s.completion))!), unit: "USDC per 1M tokens" },
      speed: fastest(eps),
      tiers: [...new Set(eps.map((e) => e.tier))],
    };
  };
  const catalogue = CATALOG.map((m) => {
    return {
      id: m.id,
      object: "model",
      created: 0,
      owned_by: m.author,
      name: m.name,
      description: m.description,
      context_length: m.contextLength,
      cusp: {
        licence: m.licence,
        hf_repo: m.hfRepo,
        manifests: m.manifests.map((x) => ({ root: x.root, repo: x.repo, commit: x.commit, file: x.file ?? null, quantization: x.quantization, base: x.base ?? null })),
        ...offeredBy(live.filter((e) => e.model === m.id)),
        supports: m.supports,
      },
    };
  });
  // Models providers publish from their own machines, after the catalogue. A failure here must not hide the catalogue.
  const community = (await listCommunity(c.env.DB, now).catch((e: unknown) => (console.error("community models", String(e)), []))).map((r) => {
    const m = communityModel(r);
    const mine = up.find((e) => e.model === r.id && e.provider === r.provider && e.community === 1);
    return {
      id: m.id,
      object: "model",
      created: Math.floor(r.created_at / 1000),
      owned_by: m.author,
      name: m.name,
      description: m.description,
      context_length: m.contextLength,
      cusp: {
        licence: m.licence,
        hf_repo: null,
        // No catalogue build is pinned: the fingerprint below names the file.
        manifests: [],
        ...offeredBy(mine ? [toEndpoint(mine)] : []),
        supports: m.supports,
        ...communityView(r, mine ? { tps: mine.tps_p50, ttftMs: mine.ttft_p50_ms } : null),
      },
    };
  });
  const data = [...catalogue, ...community];
  if (c.env.LIST_AUTO_MODEL !== "1") return c.json({ object: "list", data });
  // Last, so a client that takes the first live model still gets a real one.
  const auto = {
    id: AUTO_MODEL,
    object: "model",
    created: 0,
    owned_by: "cusp",
    name: "Auto",
    description: "CUSP picks the best live model for each request: one that fits the context, tools and JSON mode asked for, by reputation, size and price. The answer and its receipt name the model that ran, and it is billed at that model's price.",
    context_length: Math.max(...(live.length ? live.map((e) => e.contextLength) : CATALOG.map((m) => m.contextLength))),
    cusp: {
      auto: true,
      licence: "varies",
      hf_repo: null,
      manifests: [],
      endpoints: live.length,
      pricing: { prompt: null, completion: null, unit: "USDC per 1M tokens" },
      tiers: [...new Set(live.map((e) => e.tier))],
      supports: { tools: true, json: true, reasoning: true },
    },
  };
  return c.json({ object: "list", data: [...data, auto] });
});

function endpointView(r: EndpointRow, env: Env, standings: Standings) {
  const e = toEndpoint(r);
  const shown = displayPrice(e.price, feesOf(env));
  const st = standings.of(r);
  return {
    provider: r.provider,
    node: r.signer,
    name: r.name,
    operator: r.operator,
    model: r.model,
    ...(r.community === 1 ? { community: true } : {}),
    manifest_root: r.manifest_root,
    quantization: r.quantization,
    context_length: r.context_length,
    max_output: r.max_output,
    supports: e.supports,
    status: r.status,
    routable: !!r.routable && !st.held,
    reason: r.reason ?? st.reason,
    tier: r.tier,
    score_bps: r.score_bps,
    // What the verifier found and how routing follows it (verifier/standing.ts).
    routing: { weight: st.weight, held: st.held?.code ?? null, reason: st.reason, verifier: st.verifier, probation_cap: st.probation_cap },
    pricing: r.price_in === null ? null : { prompt: micro(shown.prompt), completion: micro(shown.completion), cached: micro(shown.cached), provider_prompt: micro(e.price.priceIn), provider_completion: micro(e.price.priceOut), unit: "USDC per 1M tokens" },
    ttft_p50_ms: r.ttft_p50_ms,
    tps_p50: r.tps_p50,
    capacity: r.capacity,
    phase: r.phase,
    cold_start_ms: r.cold_start_ms,
    engine: r.engine,
    gpu_class: r.gpu_class,
    connected: !!r.connected && Date.now() - r.last_seen < STALE_MS,
    last_seen: r.last_seen,
  };
}

/** Before a node hashes and measures a file: may this provider publish under this name (catalog/community.ts)? */
app.get("/v1/community/:handle/:slug/available", async (c) => {
  const provider = c.req.query("provider");
  if (provider !== undefined && !isPubkey(provider)) throw badRequest("invalid_provider", "provider must be a wallet address");
  const id = `${c.req.param("handle")}/${c.req.param("slug")}`;
  const reason = await nameProblem(c.env.DB, id, provider ?? null);
  return c.json({ id, available: reason === null, reason }, 200, { "cache-control": "no-store" });
});

/** Per catalogue model: measured speed by device class and the last day's demand, for providers choosing a model. */
app.get("/v1/provider-insights", async (c) => {
  const now = Date.now();
  const [rows, demand] = await Promise.all([
    allEndpoints(c.env.DB, { includeOffline: true }),
    // Paid demand only: buyers' requests (traffic NULL; not CUSP's own, not keep-warm) that paid the provider.
    c.env.DB.prepare("SELECT model, COUNT(*) AS requests, SUM(completion_tokens) AS completion_tokens FROM requests WHERE created_at > ? AND status = 'ok' AND traffic IS NULL AND CAST(provider_micro AS INTEGER) > 0 GROUP BY model")
      .bind(now - DEMAND_WINDOW_MS)
      .all<DemandRow>(),
  ]);
  const data = providerInsights(CATALOG.map((m) => m.id), rows, demand.results, now, STALE_MS);
  return c.json({ object: "list", window: { measured_days: MEASURED_WINDOW_MS / 86_400_000, demand_days: DEMAND_WINDOW_MS / 86_400_000 }, data }, 200, { "cache-control": "public, max-age=300" });
});

app.get("/v1/models/:author/:slug/endpoints", async (c) => {
  // Auto has no endpoints of its own: each one is listed under the model it serves.
  if (`${c.req.param("author")}/${c.req.param("slug")}` === AUTO_MODEL) return c.json({ model: AUTO_MODEL, data: [] });
  const id = `${c.req.param("author")}/${c.req.param("slug")}`;
  const m = findModel(id) ?? (await namedCommunity(c.env.DB, [id], () => false)).get(id.toLowerCase());
  if (!m) throw notFound("model_not_found", "no such model");
  const [rows, standings] = await Promise.all([allEndpoints(c.env.DB, { model: m.id, includeOffline: c.req.query("all") === "1" }), loadStandings(c.env.DB, verifierAccounts(c.env))]);
  return c.json({ model: m.id, data: rows.map((r) => endpointView(r, c.env, standings)) });
});

app.get("/v1/providers", async (c) => {
  const [rows, onChain] = await Promise.all([allEndpoints(c.env.DB, { includeOffline: true }), c.env.DB.prepare("SELECT provider, status FROM chain_providers").all<{ provider: string; status: string }>()]);
  const chainStatus = new Map(onChain.results.map((r) => [r.provider, r.status]));
  const by = new Map<string, EndpointRow[]>();
  for (const r of rows) by.set(r.provider, [...(by.get(r.provider) ?? []), r]);
  const data = [...by.entries()].map(([provider, all]) => [provider, withoutImpostors(all)] as const).map(([provider, rs]) => ({
    provider,
    name: rs[0]!.name,
    operator: rs[0]!.operator,
    status: rs[0]!.status,
    chain_status: chainStatus.get(provider) ?? null,
    nodes: new Set(rs.map((r) => r.signer)).size,
    models: [...new Set(rs.map((r) => r.model))],
    community_only: rs.every((r) => r.community === 1),
    connected: rs.some((r) => r.connected && Date.now() - r.last_seen < STALE_MS),
    score_bps: Math.max(...rs.map((r) => r.score_bps)),
  }));
  return c.json({ data });
});

app.get("/v1/providers/:provider", async (c) => {
  const provider = c.req.param("provider");
  const rows = withoutImpostors(await allEndpoints(c.env.DB, { provider, includeOffline: true }));
  if (!rows.length) throw notFound("provider_not_found", "no such provider");
  const { hours } = await totalsOf(c.env.DB, provider);
  const sum = (k: "requests" | "ok" | "earned" | "completion_tokens") => hours.reduce((n, h) => n + h[k], 0);
  const stats = { requests: sum("requests"), ok: sum("ok"), earned_micro: sum("earned"), completion_tokens: sum("completion_tokens") };
  // Stake as last read from chain (chain sync); null for a provider the sync has not seen.
  const [chain, standings] = await Promise.all([
    c.env.DB.prepare("SELECT status, stake_micro, stake_mint FROM chain_providers WHERE provider = ?").bind(provider).first<{ status: string; stake_micro: string; stake_mint: string | null }>(),
    loadStandings(c.env.DB, verifierAccounts(c.env)),
  ]);
  return c.json({ provider, name: rows[0]!.name, operator: rows[0]!.operator, status: rows[0]!.status, chain_status: chain?.status ?? null, stake_micro: chain?.stake_micro ?? null, stake_mint: chain?.stake_mint ?? null, stake_mint_name: chain?.stake_mint ? mintName(chain.stake_mint) : null, endpoints: rows.map((r) => endpointView(r, c.env, standings)), last_24h: stats });
});

/**
 * What the verifier checked on one request (report kind `audit`, spec section 6): the pinned-tokenizer recount, and a
 * Token-DiFR re-score once the day's sample secret is out. Canary audits are never shown: a provider could look its
 * own requests up and learn which were tests. Null when nothing was checked.
 */
async function auditOf(db: D1Database, requestId: string, createdAt: number): Promise<{ method: string; ok: boolean | null; at: number }[] | null> {
  const day = 86_400_000;
  const methods = ["recount", ...(Math.floor(createdAt / day) < Math.floor(Date.now() / day) ? ["token-difr"] : [])];
  const ids = await Promise.all(methods.map(async (m) => (await sha256Hex(`audit|${m}|${requestId}`)).slice(0, 32)));
  const { results } = await db.prepare(`SELECT body FROM verifier_reports WHERE kind = 'audit' AND id IN (${ids.map(() => "?").join(", ")})`).bind(...ids).all<{ body: string }>();
  const out = results.flatMap((r) => {
    try {
      const b = JSON.parse(r.body) as { method?: string; ok?: boolean | null; at?: number };
      return typeof b.method === "string" && methods.includes(b.method) ? [{ method: b.method, ok: typeof b.ok === "boolean" ? b.ok : null, at: Number(b.at) || 0 }] : [];
    } catch {
      return [];
    }
  });
  return out.length ? out : null;
}

app.get("/v1/generation", async (c) => {
  const id = c.req.query("id") ?? "";
  const row = await c.env.DB.prepare("SELECT * FROM requests WHERE id = ?").bind(id).first<Record<string, unknown>>();
  if (!row) throw notFound("generation_not_found", "no such generation");
  return c.json({
    id: row.id,
    model: row.model,
    provider: row.provider,
    status: row.status,
    tier: row.tier,
    cost_micro: row.billed_micro,
    usage: { prompt_tokens: row.prompt_tokens, completion_tokens: row.completion_tokens, cached_tokens: row.cached_tokens },
    ttft_ms: row.ttft_ms,
    latency_ms: row.latency_ms,
    // The gateway's own timing, independent of the node's signed ttftMs and latencyMs.
    timing: { queue_ms: row.queue_ms ?? null, ttft_ms: row.gw_ttft_ms ?? null, total_ms: row.gw_total_ms ?? null, gap_mean_ms: row.gap_mean_ms ?? null, stall_p95_ms: row.stall_p95_ms ?? null, prefix_blocks: row.prefix_blocks ?? null, hedged: row.hedged === 1 },
    receipt: row.receipt ? JSON.parse(row.receipt as string) : null,
    countersignature: row.countersig ? JSON.parse(row.countersig as string) : null,
    // The gateway's own signed clock for this answer (cusp.timing.v1); null for answers served before it began.
    timing_statement: row.timing_sig ? JSON.parse(row.timing_sig as string) : null,
    // The hour's receipts root on chain and this receipt's proof, once that hour is anchored.
    anchor: await anchorFor(c.env.DB, row.created_at as number, (row.receipt_hash as string | null) ?? null),
    audit: await auditOf(c.env.DB, row.id as string, row.created_at as number),
    created_at: row.created_at,
  });
});

registerVerifierRoutes(app);
registerReceiptRoutes(app);
registerLiveRoutes(app);
registerNetworkRoutes(app);

/* ---------- chat ---------- */

/** Prefix routes seen in this isolate: a fan-out burst lands together even before its D1 rows are written. */
const recentPrefixes = new RecentPrefixes();

/** Models tried for one request before giving up. */
const MAX_MODELS_TRIED = 3;
/** A body up to this size is read before the key is known; a larger one waits for it. */
const EARLY_BODY_BYTES = 64 * 1024;

/** Deepest warm prefix-index depth per signer for these keys, from this isolate and from D1. */
async function prefixLookup(env: Env, model: string, keys: PrefixKey[]): Promise<Map<string, number>> {
  const out = recentPrefixes.lookup(model, keys);
  try {
    const { results } = await env.DB.prepare(`SELECT signer, MAX(depth) AS depth FROM prefix_routes WHERE model = ? AND at > ? AND hash IN (${keys.map(() => "?").join(", ")}) GROUP BY signer`)
      .bind(model, Date.now() - PREFIX_TTL_MS, ...keys.map((k) => k.hash))
      .all<{ signer: string; depth: number }>();
    for (const r of results) out.set(r.signer, Math.max(out.get(r.signer) ?? 0, r.depth));
  } catch (e) {
    console.error("prefix lookup", String(e));
  }
  return out;
}

/** Record that `signer` is serving these prefixes (and session), so the next request with them can follow. */
async function prefixRecord(env: Env, model: string, keys: PrefixKey[], signer: string): Promise<void> {
  const at = Date.now();
  await env.DB.batch(
    keys.map((k) =>
      env.DB.prepare("INSERT INTO prefix_routes (model, hash, signer, depth, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (model, hash, signer) DO UPDATE SET depth = excluded.depth, at = excluded.at").bind(model, k.hash, signer, k.depth, at),
    ),
  ).catch((e) => console.error("prefix record", String(e)));
}

app.get("/v1/chat/completions", async (c) => {
  // x402 clients close a payment channel with a GET: once for the terms, once with the `refund` payload.
  const door = frontDoor(c.env, new URL(c.req.url), paymentEngine(c.env));
  if (!door) throw new ApiError(405, "invalid_request_error", "method_not_allowed", "send chat completions with POST");
  return door.handleGet(c.req.raw);
});

/**
 * Chat completions. Four ways to pay (docs/spec.md section 7):
 *   - an API key or app session: the account's credits or operator channel, billed by the node's object;
 *   - session mode (`x-cusp-channel`, `x-cusp-voucher`, `x-cusp-auth`): the buyer's own channel, receipt before voucher;
 *   - an agent's own signature (`x-cusp-auth` with no key): its owner's credits, as with its API key;
 *   - no key at all: the 402 front door (x402 `exact`, `upto` and `batch-settlement`, MPP `session`), pay per request.
 *
 * Two levels of failover before the first token: another provider of the same model, then another model.
 */
app.post("/v1/chat/completions", async (c) => {
  const acceptedAt = Date.now();
  const spans = new Spans(acceptedAt);
  const headers = c.req.raw.headers;
  const paysAtDoor = isFrontDoorRequest(headers);
  const signed = !paysAtDoor && !headers.get("authorization") && headers.has(AUTH_HEADER);
  const mode: "account" | "session" | "door" = isSessionRequest(headers) ? "session" : paysAtDoor || !(signed || headers.get("authorization")) ? "door" : "account";
  const engine = mode === "account" ? null : paymentEngine(c.env);
  // What routing needs from the database, read while the key is looked up: every trip there costs the same, however much
  // it brings, so the first request in a while waits for one trip instead of four. A refusal leaves the reads to finish
  // for the next request.
  const later = laterOf(c);
  const directory = spans.time("directory", () => Promise.all([liveEndpoints(c.env.DB, later), loadStandings(c.env.DB, verifierAccounts(c.env), later), loadStarters(c.env.DB, later)]));
  later(directory.catch(() => undefined));
  const door = mode === "door" ? frontDoor(c.env, new URL(c.req.url), engine!) : null;
  if (mode === "door" && !door) throw unauthorized("send an API key (Authorization: Bearer cusp_sk_...); pay-per-request is not enabled on this gateway");
  const channel = mode === "session" ? (headers.get(CHANNEL_HEADER) ?? "") : null;
  /** The body, parsed, with the community models it names: catalogue models need no read. */
  const readRequest = async (text: string) => {
    let raw: Record<string, unknown>;
    try {
      raw = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw badRequest("invalid_json", "body is not valid JSON");
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw badRequest("invalid_body", "body must be a JSON object");
    return { text, raw, named: await namedCommunity(c.env.DB, [raw.model, ...(Array.isArray(raw.models) ? raw.models : [])], (id) => !!findModel(id)) };
  };
  const byNetwork = async () => {
    if (c.env.RATE_LIMITER && !(await c.env.RATE_LIMITER.limit({ key: `door:${clientIp(c)}` })).success) throw rateLimited();
  };
  // A signature covers the body, so a signed request is limited by network until its body is read and checked: who it
  // names is only a claim.
  // A small body is read while the key is looked up, with the community models it names. Whatever is wrong with it is
  // said in its turn, after the key's own refusals.
  const early = mode === "account" && !signed && Number(headers.get("content-length") ?? Infinity) <= EARLY_BODY_BYTES ? readBody(c.req.raw, EARLY_BODY_BYTES).then(readRequest) : null;
  early?.catch(() => undefined);
  const bearerAuth = mode === "account" && !signed ? await spans.time("key", () => authenticate(c)) : null;
  if (!bearerAuth) await byNetwork();
  const body = bearerAuth ? null : await spans.time("body", () => readBody(c.req.raw, MAX_BODY_BYTES));
  let paying: Extract<SessionRequest, { ok: true }> | null = null;
  if (mode === "session") {
    const sr = await spans.time("session", () => sessionRequest(headers, "POST", new URL(c.req.url).pathname, body!, engine!));
    if (!sr.ok) throw new ApiError(sr.status, sr.status === 402 ? "insufficient_balance" : sr.status === 401 ? "authentication_error" : "invalid_request_error", sr.code, sr.message);
    paying = sr;
  }
  const auth = mode === "account" ? (bearerAuth ?? (await spans.time("key", () => authenticateSigned(c, body!)))) : null;
  await spans.time("limits", async () => {
    if (auth && c.env.RATE_LIMITER && !(await c.env.RATE_LIMITER.limit({ key: auth.keyHash ?? auth.account })).success) throw rateLimited();
    if (auth && c.env.ACCOUNT_LIMITER && !(await c.env.ACCOUNT_LIMITER.limit({ key: `acct:${auth.account}` })).success) throw rateLimited("rate limit exceeded for this account, over all its keys");
  });
  // An agent key (docs/agent-wallets.md): its refusals go in its spend log, and a stopped, paused or expired one goes no
  // further. A channel signed for by a registered agent is that agent paying, under the same rules.
  const found = paying ? await spans.time("key", () => loadKey(c, "k.agent_key = ?", paying.signer)) : null;
  const keyHash = found?.hash ?? auth?.keyHash ?? null;
  let key = found?.key ?? auth?.key ?? null;
  const agent: AgentRef | null = key && keyHash ? { account: key.account, keyHash, model: null } : null;
  if (agent) c.set("agent", agent);
  if (key) checkState(key.policy, acceptedAt, key.stoppedAt);
  // One registered on Solana runs only under the rules its owner signed there (keys/onchain.ts).
  if (key?.agentKey && keyHash) {
    const registered = key;
    key = await spans.time("chain", () => heldToChain(c, keyHash, registered));
    checkState(key.policy, acceptedAt, key.stoppedAt);
  }
  const { text, raw, named } = await spans.time("body", async () => early ?? readRequest(body ?? (await readBody(c.req.raw, MAX_BODY_BYTES))));
  // Which models may answer, in order: the ones named, then (unless opted out) the closest live ones (routing/models.ts).
  const find = (id: string): CatalogModel | undefined => findModel(id) ?? named.get(id.trim().toLowerCase());
  const catalog = named.size ? [...CATALOG, ...named.values()] : CATALOG;
  const want = askedModels(raw, find);
  const requested = want.asked[0]!;
  if (agent) agent.model = requested;
  // The API key's own rules: which models may answer, the most it pays, and its backup (keys/policy.ts).
  const policy = key?.policy ?? null;
  const traffic = trafficHeader(headers);
  checkModels(policy, want);
  const asSent = prepareChat(raw, find(requested) ?? CATALOG[0]!, randomU32(), maxOutputOf(want.asked, catalog));
  const base = policy?.maxPrice ? { ...asSent, prefs: withKeyPrice(asSent.prefs, policy.maxPrice) } : asSent;
  if (mode === "door" && base.clientStream) throw badRequest("stream_unavailable", "pay-per-request answers are not streamed: send stream: false, or use an API key or a session channel to stream");
  // Who the request is for: prefix/session affinity is scoped to it.
  const scope = auth?.account ?? channel ?? `door:${clientIp(c)}`;
  const f = feesOf(c.env);
  // The verifier's results and the probation cap (verifier/standing.ts); its own canaries are never held back.
  const verifierBuyer = !!auth && verifierAccounts(c.env).includes(auth.account);
  const [liveRows, standings, starters] = await directory;
  const allEndpoints = withStarters(withStanding(liveRows, toEndpoint, standings, verifierBuyer), starters);
  // The key's provider and tier rules narrow the endpoints before routing; its price limit rides on the request's.
  const endpoints = policy?.allowedProviders || policy?.minTier ? allEndpoints.filter((e) => endpointAllowed(policy, e)) : allEndpoints;
  const usable = catalogFor(policy, catalog);
  const plan = planModels({ asked: want, prep: base, endpoints, fees: f, catalog: usable, backup: policy?.backupModel });
  const liveModels = usable.filter((m) => !m.community && endpoints.some((e) => e.model === m.id)).map((m) => m.id);
  // Demand the capacity plan should answer, whether or not another model takes the request.
  if (requested !== AUTO_MODEL && plan.skipped.get(requested) === "no live provider") c.executionCtx.waitUntil(recordShed(c.env.DB, requested));
  if (!plan.choices.length) {
    // When only the key's own rules are in the way (providers, tier, price), say which: retrying would not help.
    const ruled = policy
      ? routingRuleError(policy, allEndpoints, (lifted) => {
          const p = lift(policy, lifted);
          const prep = p.maxPrice ? { ...asSent, prefs: withKeyPrice(asSent.prefs, p.maxPrice) } : asSent;
          return planModels({ asked: want, prep, endpoints: allEndpoints.filter((e) => endpointAllowed(p, e)), fees: f, catalog: usable, backup: policy.backupModel }).choices;
        }, f)
      : null;
    if (ruled) throw ruled;
    const eta = requested !== AUTO_MODEL && !endpoints.some((e) => e.model === requested) ? await loadingEta(c.env.DB, requested) : null;
    const why = want.asked.flatMap((id) => plan.skipped.get(id) ?? []).join("; ");
    const wait = eta ? `; one is loading it and should be ready in about ${eta} s` : "";
    const next = find(requested)?.community
      ? `Only its own provider serves a community model, and no other model stands in for it: try again when it is back, or name others in models.${liveModels.length ? ` Live now: ${liveModels.join(", ")}.` : ""}`
      : !liveModels.length ? `No model${policy?.allowedModels ? " this API key allows" : ""} has a live provider at the moment; try again in a minute.` : `Live now: ${liveModels.join(", ")}.${want.fallbacks ? " None of them fits this request's context, tools, max_tokens or provider rules." : " This request turned model fallback off; remove fallbacks: false (or provider.allow_fallbacks: false) to let one of them answer."}`;
    throw noProvider(`no provider can serve ${want.asked.join(", ")} right now${why ? ` (${why})` : ""}${wait}. ${next}`, { live_models: liveModels, ...(eta ? { retry_after_s: eta } : {}) });
  }
  const choices = firstChoices(plan.choices, MAX_MODELS_TRIED, policy?.backupModel);
  const created = Math.floor(Date.now() / 1000);

  /** One model's providers in routing order, and the most any of them could cost: what is held while it is tried. */
  const candidatesOf = async ({ model, prep, routed }: ModelChoice) => {
    // Prefix-cache and session affinity (routing/prefix.ts): which nodes recently served this prompt's prefix or session.
    const pkeys = await prefixKeys(model.id, promptText(raw.messages as unknown[], raw.tools));
    const skey = sessionKeyOf(raw, c.req.header("x-cusp-session"));
    const keys: PrefixKey[] = skey ? [...pkeys, await sessionKey(scope, model.id, skey)] : pkeys;
    const mine = endpoints.filter((e) => e.model === model.id);
    const cachedDepth = mine.length > 1 && keys.length ? await spans.time("prefix", () => prefixLookup(c.env, model.id, keys)) : new Map<string, number>();
    const r = cachedDepth.size ? routeEndpoints(mine, prep.prefs, { ...prep.needs, promptTokens: prep.promptEstimate }, f, Math.random, { cachedDepth }) : routed;
    const list = r.endpoints.slice(0, 3).map((e) => ({ e, worst: worstCase(prep.promptEstimate, effectiveMaxTokens(prep.needs, e), e.price, f), ttftMs: r.estimates.get(e.signer)?.ttftMs ?? 0 }));
    return { model, prep, pkeys, keys, cachedDepth, list, worst: list.reduce((mx, x) => (x.worst > mx ? x.worst : mx), 0n) };
  };
  type Candidates = Awaited<ReturnType<typeof candidatesOf>>;

  type Pay = { requestId: string; account: string; keyHash: string | null; hold?: Hold; ledgerName?: string; external?: { ceilingMicro: bigint }; allowance?: ServeInput["allowance"] };
  /** What each model that was tried and did not answer said last, for the fallback reason and the final error. */
  const failed = new Map<string, { code: string; res: Response | null }>();

  /**
   * Send the request to one model's providers in order until one answers; a retryable failure (offline, busy, an error
   * or no first token in time) moves on to the next. Null when none answered. `more`: another model follows.
   */
  const dispatch = async (m: Candidates, pay: Pay, more: boolean): Promise<Response | null> => {
    const { model, prep, pkeys, keys, cachedDepth, list } = m;
    let last: Response | null = null;
    for (const [i, { e, ttftMs }] of list.entries()) {
      // A request without max_tokens gets the model's default clamped to this endpoint; the receipt's request hash
      // covers what the node was actually sent.
      const mt = effectiveMaxTokens(prep.needs, e);
      const input: ServeInput = {
        requestId: pay.requestId,
        account: pay.account,
        keyHash: pay.keyHash,
        model: model.id,
        hashed: { ...prep.hashed, max_tokens: mt },
        forward: { ...(prep.forward as unknown as Record<string, unknown>), max_tokens: mt },
        clientStream: prep.clientStream,
        offer: { priceIn: e.price.priceIn.toString(), priceOut: e.price.priceOut.toString(), priceCached: e.price.priceCached.toString(), version: e.offerVersion },
        ...(pay.hold ? { hold: pay.hold } : {}),
        ...(pay.ledgerName ? { ledgerName: pay.ledgerName } : {}),
        ...(pay.allowance ? { allowance: pay.allowance } : {}),
        ...(pay.external ? { billing: "external" as const, ceilingMicro: pay.external.ceilingMicro.toString() } : {}),
        ...(traffic ? { traffic } : {}),
        created,
        deadlineMs: deadlineMs(model, e, mt),
        acceptedAt,
        ...(e.probationCapMicro ? { probation: true } : {}),
        prefix: { keys: pkeys.filter((k) => k.depth >= FANOUT_MIN_BLOCKS).map((k) => k.hash).reverse(), blocks: cachedDepth.get(e.signer) ?? 0 },
        // Hung nodes are given up on; a long prompt gets four times its estimated first token.
        ...(more || i < list.length - 1 ? { firstFrameMs: Math.max(Number(c.env.FIRST_TOKEN_TIMEOUT_MS ?? 60_000), Math.round(4 * ttftMs)) } : {}),
        requestedModel: requested,
        fallbackReason: requested === AUTO_MODEL || requested === model.id ? null : fallbackReason(requested, plan.skipped, failed.get(requested)?.code),
      };
      // On probation: take this request's hold (the most it can be billed) from the provider's cap for today, so requests
      // running at once cannot pass it together (verifier/probation-cap.ts).
      const meter = e.probationCapMicro ? c.env.PROVIDER_LEDGER.get(c.env.PROVIDER_LEDGER.idFromName(e.provider)) : null;
      if (meter) {
        const most = pay.hold?.amountMicro ?? pay.external?.ceilingMicro.toString() ?? m.worst.toString();
        const got = await spans.time("probation", async (): Promise<Reservation> => meter.reserveProbation(e.provider, reservationId(pay.requestId, e.signer), most, e.probationCapMicro!, Date.now() + input.deadlineMs + RESERVATION_GRACE_MS)).catch((err) => {
          console.error("probation cap", e.provider, String(err));
          return { ok: false as const, leftMicro: "0" };
        });
        if (!got.ok) {
          last = errorResponse(new ApiError(503, "provider_error", "probation_cap", `this provider is on probation and can be routed ${usdc(BigInt(got.leftMicro))} USDC more today; this request may cost up to ${usdc(BigInt(most))}. Its cap resets at 00:00 UTC`));
          continue;
        }
      }
      /** The node's object counts the request when it ends; one it never took is given back here. */
      const unreserve = async () => void (await meter?.settleProbation(e.provider, reservationId(pay.requestId, e.signer), "0", created * 1000).catch((err) => console.error("probation cap", e.provider, String(err))));
      if (keys.length) {
        recentPrefixes.remember(model.id, keys, e.signer);
        c.executionCtx.waitUntil(prefixRecord(c.env, model.id, keys, e.signer));
      }
      const stub = c.env.PROVIDERS.get(c.env.PROVIDERS.idFromName(e.signer));
      let res: Response;
      const sent: ServeInput = { ...input, spans: spans.list, sentAt: Date.now() };
      try {
        res = await stub.fetch(`https://provider/serve?signer=${e.signer}`, { method: "POST", body: JSON.stringify(sent), headers: { "content-type": "application/json" } });
      } catch (err) {
        // The node's object failed: try the next node.
        console.error("serve", pay.requestId, String(err));
        last = null;
        spans.add("failed_node", sent.sentAt!);
        await unreserve();
        continue;
      }
      if (res.status >= 500 && res.headers.get("x-cusp-retryable") === "1") {
        last = res;
        spans.add("failed_node", sent.sentAt!);
        await unreserve();
        continue;
      }
      return res;
    }
    // Busy, gone or restarting nodes are missing capacity; an engine that failed (502) is not.
    if (!last || last.status === 503) c.executionCtx.waitUntil(recordShed(c.env.DB, model.id));
    const text = last ? await last.text() : "";
    let code = "no_answer";
    try {
      code = (JSON.parse(text) as { error?: { code?: string } }).error?.code ?? code;
    } catch {
      /* no body to read */
    }
    failed.set(model.id, { code, res: last ? new Response(text, { status: last.status, headers: { "content-type": "application/json" } }) : null });
    return null;
  };

  /** Every model was tried and none answered: one model's own error, or a summary of several. */
  const nobodyAnswered = (): Response => {
    const only = failed.size === 1 ? [...failed.values()][0]!.res : null;
    if (only) return only;
    return errorResponse(noProvider(`no provider answered: tried ${[...failed].map(([id, x]) => `${id} (${x.code})`).join(", ")}. Try again in a moment.`, { live_models: liveModels }));
  };

  /** Whether the agent's owner must be asked about a request that may cost `worst` (docs/agent-wallets.md, "Approvals"). */
  const asks = (worst: bigint) => !!agent && !!policy?.approvalAboveMicro && worst > BigInt(policy.approvalAboveMicro);
  let hashed: Promise<string> | null = null;
  const bodyHash = () => (hashed ??= sha256Hex(text));
  const namedApproval = agent ? c.req.header(APPROVAL_HEADER)?.trim() || null : null;
  /**
   * Use the approval the request names, once. Returns it, to give back if nothing answers; null when the request names
   * none, or one still waiting, which an allowance may cover instead.
   */
  const useApproval = async (worst: bigint): Promise<string | null> => {
    if (!namedApproval) return null;
    const now = Date.now();
    const problem = approvalProblem(await findApproval(c.env.DB, agent!.account, namedApproval), agent!.keyHash, await bodyHash(), worst, now);
    if (problem?.reason === "waiting") return null;
    if (problem) throw approvalInvalid(namedApproval, problem);
    const used = await c.env.DB.prepare("UPDATE agent_approvals SET used_at = ? WHERE id = ? AND used_at IS NULL").bind(now, namedApproval).run();
    if (!used.meta.changes) throw approvalInvalid(namedApproval, { status: "used", reason: "already_used" });
    return namedApproval;
  };
  /** Nobody approved it and no allowance covers it: put it to the owner, and refuse. */
  const askFirst = async (worst: bigint): Promise<ApiError> => {
    if (namedApproval) return approvalInvalid(namedApproval, { status: "pending", reason: "waiting" });
    const asked = await askOwner(c.env.DB, { id: `apr_${ulid()}`, account: agent!.account, keyHash: agent!.keyHash, bodyHash: await bodyHash(), model: agent!.model ?? requested, worst }, Date.now());
    return approvalRequired(asked.id, policy!.approvalAboveMicro!, worst, asked.expires_at);
  };
  /** Whether the owner raised the ask-above amount over `worst` since this isolate cached the key. */
  const raisedSince = async (worst: bigint): Promise<boolean> => {
    // One registered on Solana runs under the rules signed there, so a change counts once it is signed.
    if (key?.agentKey) return false;
    const k = await c.env.DB.prepare("SELECT approval_above_micro AS above FROM api_keys WHERE hash = ? AND revoked_at IS NULL").bind(agent!.keyHash).first<{ above: string | null }>();
    return !!k && (k.above === null || worst <= BigInt(k.above));
  };
  const giveBack = (approval: string | null) => (approval ? c.env.DB.prepare("UPDATE agent_approvals SET used_at = NULL WHERE id = ?").bind(approval).run().then(() => undefined) : Promise.resolve());

  /**
   * Hold one model's worst case, try its providers, release and move to the next model if none answered. An agent key's
   * per-request cap drops the providers (and models) that could cost more; its approval threshold asks the owner first.
   * `first` is true for the request's first hold, which counts against the key's rate limit.
   */
  /** The allowance is kept in the owner's ledger. A request paid from the agent's own channel is held in another one, so it draws on the allowance there. */
  const drawn = paying && key && keyHash ? { account: key.account, key: ledgerKey(keyHash) } : null;
  const serve = async (hold: (requestId: string, worst: bigint, first: boolean, needsAllowance: boolean) => Promise<HoldResult>, release: (h: Hold) => Promise<void>, who: { account: string; keyHash: string | null; ledgerName?: string }, refuse: (h: Extract<HoldResult, { ok: false }>, m: Candidates) => ApiError): Promise<Response> => {
    const cap = policy?.requestCapMicro ? BigInt(policy.requestCapMicro) : null;
    let overCap: bigint | null = null;
    let held1 = false;
    for (const [i, choice] of choices.entries()) {
      let m = await candidatesOf(choice);
      if (cap !== null) {
        const fits = m.list.filter((x) => x.worst <= cap);
        if (!fits.length) {
          const least = m.list.reduce((mn, x) => (x.worst < mn ? x.worst : mn), m.worst);
          overCap = overCap === null || least < overCap ? least : overCap;
          continue;
        }
        if (fits.length < m.list.length) m = { ...m, list: fits, worst: fits.reduce((mx, x) => (x.worst > mx ? x.worst : mx), 0n) };
      }
      const ask = asks(m.worst);
      const approval = ask ? await useApproval(m.worst) : null;
      const unasked = ask && !approval;
      const requestId = ulid();
      let held = await spans.time("hold", () => hold(requestId, m.worst, !held1, unasked));
      if (!held.ok && held.code === "approval_required") {
        if (!(await raisedSince(m.worst))) throw await askFirst(m.worst);
        held = await spans.time("hold", () => hold(requestId, m.worst, !held1, false));
      }
      if (!held.ok) {
        await giveBack(approval);
        // A model that was reachable failed and the next one costs more than the buyer can cover: report the failure.
        if (failed.size) break;
        throw refuse(held, m);
      }
      held1 = true;
      const res = await dispatch(m, { requestId, ...who, hold: held.hold, ...(unasked && drawn ? { allowance: drawn } : {}) }, i < choices.length - 1);
      if (res) {
        if (res.ok && !approval && (unasked || namedApproval)) c.executionCtx.waitUntil(bodyHash().then((h) => closeAnswered(c.env.DB, agent!.keyHash, h, Date.now())).catch((e: unknown) => console.error("close approval", String(e))));
        const cost = res.ok ? res.headers.get("cusp-cost-micro") : "0";
        const caps = policy && held.key ? keyHeaders(policy, held.key, held.hold.amountMicro, cost) : {};
        const usage = { ...caps, ...answerHeaders({ origin: new URL(c.req.url).origin, requestId: res.headers.get("cusp-request-id"), holdMicro: held.hold.amountMicro, costMicro: cost, ...(held.fundsLeftMicro !== undefined ? { fundsLeftMicro: held.fundsLeftMicro } : {}), keyHeaders: caps }) };
        if (!Object.keys(usage).length) return res;
        const out = new Response(res.body, res);
        for (const [k, v] of Object.entries(usage)) out.headers.set(k, v);
        return out;
      }
      await release(held.hold);
      await giveBack(approval);
    }
    if (!held1 && !failed.size && overCap !== null) throw requestCapError(policy!.requestCapMicro!, overCap);
    return nobodyAnswered();
  };
  /** Names the model a refused hold was for when it is not the one asked for: its price may differ. */
  const onModel = (m: Candidates) => (m.model.id === requested ? "" : ` on ${m.model.id}`);

  if (mode === "door") {
    // The front door takes the money (x402 transfer, or an MPP channel voucher) and captures what the receipt covers.
    // It is paid for the first model: a later one answers only within that ceiling.
    const first = await candidatesOf(choices[0]!);
    return door!.handle(new Request(c.req.url, { method: "POST", headers, body: text }), first.worst, async ({ account: payer, requestId, ceilingMicro }) => {
      let res: Response | null = null;
      for (const [i, choice] of choices.entries()) {
        const m = i === 0 ? first : await candidatesOf(choice);
        const within = { ...m, list: m.list.filter((x) => x.worst <= ceilingMicro) };
        if (!within.list.length) continue;
        res = await dispatch(within, { requestId, account: payer.id, keyHash: null, ledgerName: payer.session ? `chan:${payer.session.channel}` : payer.id, external: { ceilingMicro } }, i < choices.length - 1);
        if (res) break;
      }
      res ??= nobodyAnswered();
      const json = (await res.json()) as { cusp?: CuspMeta };
      return { status: res.status, json, actualMicro: BigInt(json.cusp?.costMicro ?? "0"), receipt: json.cusp?.receipt ?? null, headers: { "cusp-request-id": requestId, ...answerHeaders({ origin: new URL(c.req.url).origin, requestId, holdMicro: "0", costMicro: null }) } };
    });
  }

  /** The key's own limits for a hold, with what it spent through its other ledgers when a cap needs it. */
  const keyCaps = async (first: boolean, elsewhere: () => Promise<KeySpend | null>): Promise<SpendCaps> => {
    if (!keyHash) return {};
    const away = policy?.dailyCapMicro || policy?.totalCapMicro ? await elsewhere() : null;
    return { key: ledgerKey(keyHash), keyDailyMicro: policy?.dailyCapMicro, keyTotalMicro: policy?.totalCapMicro, keyRatePerMin: first ? policy?.ratePerMin : null, ...(away ? { keyElsewhere: away } : {}) };
  };
  /** A hold refused by the key's own rules or switches, as the ledger object saw them at this moment (docs/agent-wallets.md). */
  const keyRefusal = (h: Extract<HoldResult, { ok: false }>): ApiError | null => {
    const left = { needed_micro: h.neededMicro, left_micro: h.availableMicro };
    if (h.code === "agent_revoked") return new ApiError(401, "authentication_error", "agent_revoked", `${h.reason}; it cannot be used again`, { rule: "revoked" });
    if (h.code === "agents_stopped") return new ApiError(403, "permission_error", "agents_stopped", `${h.reason}; nothing is spent until they resume them on ${AGENTS_PAGE}`, { rule: "agents_stopped", stopped_at: h.at ?? null });
    if (h.code === "agent_paused") return new ApiError(403, "permission_error", "agent_paused", `${h.reason}; nothing is spent until they resume it on ${AGENTS_PAGE}`, { rule: "paused", paused_at: h.at ?? null });
    if (h.code === "agent_rate_limit") return new ApiError(429, "rate_limit_error", "agent_rate_limit", h.reason ?? "this API key's rate limit was reached", { rule: "rate_limit_per_min", limit: policy?.ratePerMin ?? null, retry_after_s: h.retryAfterS ?? 60 });
    if (h.code === "key_total_cap") return new ApiError(403, "permission_error", "key_total_cap", `${h.reason}. This cap does not reset; the key's owner can raise it on https://cusp.fi/app/keys`, { rule: "total_cap_micro", cap_micro: policy?.totalCapMicro, ...left });
    if (h.code === "key_cap") return new ApiError(429, "rate_limit_error", "key_spend_cap", `${h.reason}; the cap resets at 00:00 UTC`, { rule: "daily_cap_micro", cap_micro: policy?.dailyCapMicro, ...left });
    return null;
  };

  if (paying) {
    const sr = paying;
    // By signer too: whether this key is the channel's own is only known at the hold, and a stranger must not use up the
    // channel's limit.
    if (c.env.RATE_LIMITER && !(await c.env.RATE_LIMITER.limit({ key: `chan:${channel}:${sr.signer}` })).success) throw rateLimited();
    const undraw = async (requestId: string) => void (drawn && (await ledger(c.env, drawn.account).settleAllowance(drawn.account, drawn.key, requestId, "0")));
    return serve(
      async (requestId, worst, first, needsAllowance) => {
        const draw = needsAllowance && drawn ? await ledger(c.env, drawn.account).drawAllowance(drawn.account, drawn.key, requestId, worst.toString()) : null;
        if (draw && !draw.ok) return { ok: false, code: "approval_required", neededMicro: worst.toString(), availableMicro: draw.leftMicro };
        const caps = await keyCaps(first, async () => plus((await creditSpends(c.env, key!.account, [keyHash!])).get(keyHash!)!, await channelSpend(c.env, keyHash!, key!.channels.filter((x) => x !== channel))));
        const h = await engine!.hold(sr.account, requestId, worst, keyHash ? { caps } : {});
        if (!h.ok && draw) await undraw(requestId);
        // A channel opened for this agent without the app: its spend counts for the agent from the first request.
        if (h.ok && keyHash && !key!.channels.includes(channel!)) await c.env.DB.prepare("INSERT OR IGNORE INTO agent_channels (channel, key_hash, account, created_at) VALUES (?, ?, ?, ?)").bind(channel, keyHash, key!.account, Date.now()).run();
        return h;
      },
      async (h) => {
        await engine!.release(h);
        if (policy?.approvalAboveMicro) await undraw(h.requestId);
      },
      { account: channel!, keyHash, ledgerName: `chan:${channel}` },
      (h, m) => keyRefusal(h) ?? paymentRequired(`this request may cost up to ${micro(m.worst)} USDC${onModel(m)}; the channel can cover ${micro(h.availableMicro)}${h.reason ? ` (${h.reason})` : ""}`, { needed_micro: h.neededMicro, available_micro: h.availableMicro }),
    );
  }

  const { account } = auth!;
  const led = ledger(c.env, account);
  return serve(
    async (requestId, worst, first, needsAllowance) =>
      led.hold(account, requestId, worst.toString(), { caps: { dailyMicro: c.env.DAILY_SPEND_CAP_MICRO ?? "1000000", ...(await keyCaps(first, async () => (key!.channels.length ? channelSpend(c.env, keyHash!, key!.channels) : null))), ...(needsAllowance ? { keyNeedsAllowance: true } : {}) } }),
    (h) => led.release(h),
    { account, keyHash },
    (h, m) => {
      const own = keyRefusal(h);
      if (own) return own;
      if (h.code === "daily_cap") return new ApiError(429, "rate_limit_error", "daily_spend_cap", `${h.reason}; the cap resets at 00:00 UTC`, { needed_micro: h.neededMicro, left_micro: h.availableMicro });
      return paymentRequired(`this request may cost up to ${micro(m.worst)} USDC${onModel(m)}; ${micro(h.availableMicro)} is available. Add credits: claim daily credits on https://cusp.fi/app/credits (POST /v1/credits/faucet with your wallet session), or pay per request with no key (x402)`, { needed_micro: h.neededMicro, available_micro: h.availableMicro, top_up: "https://cusp.fi/app/credits", faucet: "/v1/credits/faucet" });
    },
  );
});

/* ---------- nodes ---------- */

app.get("/v1/node/connect", async (c) => {
  const signer = c.req.query("signer") ?? "";
  if (!isPubkey(signer)) return c.text("connect with ?signer=<receipt key>", 400);
  const stub = c.env.PROVIDERS.get(c.env.PROVIDERS.idFromName(signer));
  const url = new URL(c.req.url);
  url.pathname = "/connect";
  return stub.fetch(new Request(url.toString(), c.req.raw));
});

app.get("/v1/node/status", async (c) => {
  const signer = c.req.query("signer") ?? "";
  if (!isPubkey(signer)) throw badRequest("invalid_signer", "signer must be a receipt key");
  const [{ results }, standings] = await Promise.all([c.env.DB.prepare("SELECT * FROM endpoints WHERE signer = ?").bind(signer).all<EndpointRow>(), loadStandings(c.env.DB, verifierAccounts(c.env))]);
  const endpoints = results.map((r) => endpointView(r, c.env, standings));
  // The built-in Workers AI house node has no socket: it is connected while its endpoints are.
  const builtin = builtinNode(c.env, signer);
  if (builtin) return c.json({ connected: results.some((r) => r.connected === 1), builtin: "workers-ai", provider: builtin.provider, signer, node: builtin.node, endpoints });
  const stub = c.env.PROVIDERS.get(c.env.PROVIDERS.idFromName(signer));
  const info = (await (await stub.fetch("https://provider/info")).json()) as Record<string, unknown>;
  return c.json({ ...info, endpoints });
});

/** Leg 2 for a provider: what CUSP owes it and the latest router-signed voucher it can settle (spec section 7). */
/** A provider's latest leg-2 voucher and ledger, signed for with x-cusp-auth by one of its receipt keys (lane M's handler). */
app.get("/v1/node/vouchers", (c) => {
  const env = c.env;
  const isProviderSigner = async (provider: string, signer: string) =>
    houseProviders(env).some((h) => h.provider === provider && h.signers.includes(signer)) ||
    // Anyone can dial in and claim to be this provider; only rows the gateway matched to a registration count.
    (await env.DB.prepare("SELECT 1 FROM endpoints WHERE provider = ? AND signer = ? AND status != 'unregistered' LIMIT 1").bind(provider, signer).first()) !== null;
  const treasuryOwner = env.TREASURY_OWNER ?? publicKeyOf(hexSeed(env.OPERATOR_KEY ?? env.GATEWAY_KEY));
  return handleNodeVouchers(c.req.raw, nodeVouchersDeps(env.PROVIDER_LEDGER, isProviderSigner, { mint: primaryMint(env), treasuryOwner, cluster: env.CLUSTER ?? "devnet" }, (provider) => payoutMintOf(env.DB, provider)));
});

/* ---------- getting a provider live (src/onboarding.ts) ---------- */

const houseSet = (env: Env) => new Set(houseProviders(env).map((h) => h.provider));
registerOnboardingRoutes(app, { session, ipHash, houseProviders: houseSet });

/* ---------- provider referrals (src/referrals) ---------- */

registerReferralRoutes(app, { session, ipHash, admin: requireAdmin, houseProviders: (env) => new Set(houseProviders(env).filter((h) => h.operator === "cusp").map((h) => h.provider)) });

/* ---------- network and status ---------- */

/**
 * Network figures, one definition each, for the home page, the app's Overview and Network pages:
 * - a request is a row in `requests`; "served" means it answered (status ok); tokens served are its prompt plus
 *   completion tokens; all-time figures come from the network_totals counters, which only ever grow;
 * - online means connected and seen within STALE_MS, as /v1/providers and each endpoint's `connected` say;
 * - providers registered on chain are the synced `chain_providers` rows not exiting; house providers are configured;
 * - speed is timed by the provider's node, from receiving a request to its first token, over the requests of people using
 *   CUSP (src/traffic.ts leaves out its own checks). `ttft` is the median over the whole network and `fastest_route` the
 *   provider and model serving now with the lowest one, each with its window and count (speedOf in network.ts).
 */
app.get("/v1/network/stats", async (c) => {
  const db = c.env.DB;
  const now = Date.now();
  const day = now - 86_400_000;
  const totals = (since: number | null) =>
    db
      .prepare(
        `SELECT COUNT(*) AS requests, COALESCE(SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END), 0) AS ok, SUM(prompt_tokens) AS prompt_tokens, SUM(completion_tokens) AS completion_tokens, COALESCE(SUM(CASE WHEN status = 'ok' THEN COALESCE(prompt_tokens, 0) + COALESCE(completion_tokens, 0) ELSE 0 END), 0) AS tokens_served, SUM(CAST(billed_micro AS INTEGER)) AS billed_micro, COUNT(DISTINCT account) AS accounts, MIN(created_at) AS since FROM requests WHERE traffic IS NOT 'warm'${since === null ? "" : " AND created_at > ?"}`,
      )
      .bind(...(since === null ? [] : [since]))
      .first<Record<string, number | null>>();
  const [req, counters, live, chain, speed] = await Promise.all([
    totals(day),
    readTotals(db),
    db.prepare("SELECT provider, signer, model FROM endpoints WHERE connected = 1 AND last_seen > ?").bind(now - STALE_MS).all<{ provider: string; signer: string; model: string }>().then((r) => r.results),
    db.prepare("SELECT COUNT(*) AS n FROM chain_providers WHERE status != 'exiting'").first<{ n: number }>().catch(() => null),
    speedOf(db, { now }),
  ]);
  const { since: _since, ...last24 } = req ?? {};
  // All time from the never-pruned counters (migration 0016); the requests log only before that has run.
  const all = counters ?? (await totals(null));
  return c.json(
    {
      last_24h: last24,
      all_time: all,
      live: { providers: new Set(live.map((e) => e.provider)).size, nodes: new Set(live.map((e) => e.signer)).size, endpoints: live.length, models: new Set(live.map((e) => e.model)).size },
      providers: { registered_on_chain: chain?.n ?? null, house: houseProviders(c.env).length },
      models_listed: CATALOG.length,
      ttft: speed.network,
      fastest_route: speed.fastest_route,
      // The same requests timed through the gateway: its own time before the provider had the request is in it.
      end_to_end: speed.end_to_end,
      house_providers: houseProviders(c.env).length,
    },
    200,
    { "cache-control": "public, max-age=30" },
  );
});

/** Warm nodes each model needs, for operators' autoscalers. Advisory and network-wide (spec section 5, "Warm capacity"). */
app.get("/v1/capacity", async (c) => c.json({ data: (await readPlans(c.env.DB)).map(planView) }, 200, { "cache-control": "public, max-age=60" }));

app.get("/v1/capacity/:author/:slug", async (c) => {
  const m = findModel(`${c.req.param("author")}/${c.req.param("slug")}`);
  if (!m) throw notFound("model_not_found", "no such model");
  const plan = (await readPlans(c.env.DB)).find((p) => p.model === m.id);
  if (!plan) throw notFound("no_plan", "no capacity plan yet; the first one is written within 5 minutes of deployment");
  return c.json(planView(plan), 200, { "cache-control": "public, max-age=60" });
});

app.get("/v1/status", async (c) => {
  const t0 = Date.now();
  let db = "ok";
  try {
    await c.env.DB.prepare("SELECT 1").first();
  } catch {
    db = "down";
  }
  const live = await c.env.DB.prepare("SELECT model, COUNT(*) AS endpoints FROM endpoints WHERE connected = 1 AND routable = 1 AND last_seen > ? GROUP BY model").bind(Date.now() - STALE_MS).all<{ model: string; endpoints: number }>();
  const hourAgo = Date.now() - 3_600_000;
  const recent = await c.env.DB.prepare("SELECT COUNT(*) AS n, SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) AS ok, AVG(CASE WHEN status = 'ok' AND traffic IS NULL THEN ttft_ms END) AS ttft_ms FROM requests WHERE created_at > ? AND traffic IS NOT 'warm'").bind(hourAgo).first<{ n: number; ok: number; ttft_ms: number | null }>();
  // ttft_ms is the hour's average (kept for older clients); ttft_p50_ms is the median. Both leave out CUSP's own checks.
  const [p50, speed] = await Promise.all([ttftMedian(c.env.DB, hourAgo), speedOf(c.env.DB)]);
  const models = CATALOG.map((m) => ({ model: m.id, endpoints: live.results.find((r) => r.model === m.id)?.endpoints ?? 0 }));
  // Anchoring is live while a receipts root has been posted on chain within the last three hours.
  const anchored = await c.env.DB.prepare("SELECT MAX(posted_at) AS at FROM anchors WHERE kind = 'receipts' AND signature IS NOT NULL").first<{ at: number | null }>();
  const sinceAnchor = anchored?.at ? Date.now() - anchored.at : null;
  const anchoring = sinceAnchor === null ? "not yet live" : sinceAnchor < 3 * 3_600_000 ? "hourly roots on Solana" : `delayed: last root ${Math.round(sinceAnchor / 3_600_000)} h ago`;
  return c.json({
    status: db === "ok" && models.some((m) => m.endpoints > 0) ? "operational" : db === "ok" ? "degraded" : "down",
    components: { api: "ok", directory: db, payments: doorConfigured(c.env) ? "credits, pay per request, sessions" : "credits", anchoring, fee_payers: await feePayerStatus(c.env.DB), provider_faucet: await faucetStatus(c.env) },
    models,
    last_hour: recent ? { ...recent, ttft_p50_ms: p50.p50_ms } : recent,
    first_token: speed,
    checked_in_ms: Date.now() - t0,
  });
});

/* ---------- admin (devnet test credits) ---------- */

/** Sync the provider registry from chain now (the cron does it every 5 minutes). */
app.post("/v1/admin/chain/sync", async (c) => {
  await requireAdmin(c);
  const n = await syncRegistry(c.env as Env & { SOLANA_RPC_URL?: string; CUSP_PROGRAM_ID?: string });
  if (n === null) throw new ApiError(503, "server_error", "chain_unavailable", "no Solana RPC is configured");
  return c.json({ providers: n });
});

/** Anchors, latest period first (receipts are hourly, usage and scores daily), and each hour's leaf file (its sha256 is the anchor's leaves_hash). */
app.get("/v1/anchors", async (c) => {
  return c.json({ data: await latestAnchors(c.env.DB) }, 200, { "cache-control": "public, max-age=60" });
});
app.get("/v1/anchors/receipts/:file", async (c) => {
  const m = /^([0-9]{1,10})\.json$/.exec(c.req.param("file"));
  if (!m) throw notFound("anchor_not_found", "use /v1/anchors/receipts/<unix hour>.json");
  const row = await c.env.DB.prepare("SELECT leaves FROM anchors WHERE kind = 'receipts' AND epoch = ? AND count > 0").bind(Number(m[1])).first<{ leaves: string }>();
  if (!row) throw notFound("anchor_not_found", "no receipts anchored for that hour");
  return c.body(leafFile(Number(m[1]), JSON.parse(row.leaves) as string[]), 200, { "content-type": "application/json", "cache-control": "public, max-age=86400, immutable" });
});
registerRoyaltyRoutes(app, requireAdmin);
registerTrafficRoutes(app, requireAdmin);
registerStatsRoutes(app);
app.post("/v1/admin/anchors/run", async (c) => {
  await requireAdmin(c);
  const body = await readJson(c.req.raw, z.object({ now: z.unknown() }).partial());
  const deps = anchorDeps(c.env, c.env.PUBLIC_API_URL ?? new URL(c.req.url).origin);
  return c.json({ data: await anchorReceipts({ ...deps, now: typeof body.now === "number" ? body.now : undefined }) });
});

/** The settlement loop (lane M's PaymentsOps, one object named "ops"): its last pass and work list, or run a pass now. */
type OpsRpc = { status(): Promise<unknown>; runNow(): Promise<unknown> };
const opsStub = (env: Env) => {
  const ns = (env as unknown as { PAYMENTS_OPS?: DurableObjectNamespace }).PAYMENTS_OPS;
  return ns ? (ns.get(ns.idFromName("ops")) as unknown as OpsRpc) : null;
};
app.get("/v1/admin/payments", async (c) => {
  await requireAdmin(c);
  const ops = opsStub(c.env);
  if (!ops) throw notFound("payments_ops_unbound", "the settlement loop is not bound");
  return c.json(await ops.status());
});
app.post("/v1/admin/payments/run", async (c) => {
  await requireAdmin(c);
  const ops = opsStub(c.env);
  if (!ops) throw notFound("payments_ops_unbound", "the settlement loop is not bound");
  return c.json(await ops.runNow());
});

app.post("/v1/admin/credits", async (c) => {
  await requireAdmin(c);
  const body = await readJson(c.req.raw, z.object({ account: walletSchema, micro: z.string().regex(/^[1-9][0-9]{0,11}$/, "must be micro-USDC as a string of digits") }), "invalid");
  return c.json(await ledger(c.env, body.account).addCredits(body.account, body.micro));
});

/** Publish the built-in Workers AI house node's endpoints now (the cron does it every 5 minutes). */
app.post("/v1/admin/house/publish", async (c) => {
  await requireAdmin(c);
  return publishHouse(c.env);
});

async function publishHouse(env: Env): Promise<Response> {
  const b = builtinNode(env);
  if (!b) return Response.json({ published: false, reason: "Workers AI house node not configured" });
  return env.PROVIDERS.get(env.PROVIDERS.idFromName(b.signer)).fetch(`https://provider/builtin?signer=${b.signer}`);
}

app.notFound((c) => errorResponse(notFound("route_not_found", `no route ${c.req.method} ${new URL(c.req.url).pathname}`)));

export default {
  fetch: app.fetch,
  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    // Nodes whose object died without a close frame: mark them offline so the directory stays honest.
    await env.DB.prepare("UPDATE endpoints SET connected = 0 WHERE connected = 1 AND last_seen < ?").bind(Date.now() - 15 * 60_000).run();
    // The built-in house node has no socket to keep its rows fresh; refresh them here.
    await publishHouse(env);
    // Providers registered on the program: status, receipt keys and offers (a node's next hello or status picks them up).
    await syncRegistry(env as Env & { SOLANA_RPC_URL?: string; CUSP_PROGRAM_ID?: string }).catch((e: unknown) => console.log(`chain registry: ${String(e)}`));
    await refreshChangedNodes(env, houseSet(env)).catch((e: unknown) => console.log(`node refresh: ${String(e)}`));
    await updateCapacity(env);
    // SOL of the keys that pay the gateway's fees: alert when low, and on devnet ask for an airdrop (A6).
    await checkFeePayers(env as FeeEnv).catch((e: unknown) => console.log(`fee payers: ${String(e)}`));
    await checkFaucet(env).catch((e: unknown) => console.log(`provider faucet: ${String(e)}`));
    // Referrals that met the bar since the last run (an invited provider finished probation, or served enough).
    await refreshReferrals(env.DB, env).catch((e: unknown) => console.log(`referrals: ${String(e)}`));
    await env.DB.prepare("DELETE FROM prefix_routes WHERE at < ?").bind(Date.now() - 6 * PREFIX_TTL_MS).run();
    // Anchor the hours that have ended (kind Receipts, signed by the program's operator).
    const anchored = await anchorReceipts(anchorDeps(env, env.PUBLIC_API_URL ?? "https://api.cusp.fi")).catch((e: unknown) => [{ error: String(e) }]);
    for (const a of anchored) if ("error" in a && a.error) console.log(`anchor: ${JSON.stringify(a)}`);
    // Once a day: the developer share of the day that ended, anchored as a usage root and moved into each model's vault.
    const funded = await fundDevVaults(fundDeps(env, env.PUBLIC_API_URL ?? "https://api.cusp.fi")).catch((e: unknown) => [{ error: String(e) }]);
    for (const f of funded) if (f.error) console.log(`dev vaults: ${JSON.stringify(f)}`);
    // Referral rewards: take in checked work, and once a day pay what is due out of CUSP's fee.
    const rewards = await runReferralRewards(env).catch((e: unknown) => (console.log(`referral rewards: ${String(e)}`), null));
    for (const p of rewards?.paid ?? []) if (p.state === "failed") console.log(`referral payout: ${JSON.stringify(p)}`);
    // The verifier's feed bodies live 7 days; its nonces only need to outlast the 120 s clock skew.
    await env.DB.batch([env.DB.prepare("DELETE FROM request_bodies WHERE created_at < ?").bind(Date.now() - 7 * 86_400_000), env.DB.prepare("DELETE FROM verifier_nonces WHERE at < ?").bind(Date.now() - 600_000), env.DB.prepare("DELETE FROM signin_nonces WHERE at < ?").bind(Date.now() - 2 * SIGNIN_TTL_SECS * 1000)]);
    // The public figures (GET /v1/stats), last: nothing else waits for them.
    await statsCron(env).catch((e: unknown) => console.log(`stats: ${String(e)}`));
  },
} satisfies ExportedHandler<Env>;
