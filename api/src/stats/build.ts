/**
 * The body of GET /v1/stats, computed from D1 alone: requests, accounts and money the gateway recorded, and the
 * program's transactions as src/stats/chain.ts read them. Every figure is split into people using CUSP and CUSP's own
 * checks, tests and nodes; whatever cannot be told apart is counted as CUSP's, so users are never overstated.
 */
import type { Latency, MovedKey, PayMode, Split, StatsBody, Total, Money, RangeStats, WalletType } from "../../../lib/cusp/stats-types";
import { CUSP_V2_PROGRAM } from "../anchor/receipts";
import { CATALOG } from "../catalog/models";
import { STALE_MS } from "../directory/endpoints";
import { fees, houseProviders, type Env } from "../env";
import { splitMargin } from "../network";
import { OPERATOR_KINDS } from "./chain";

export type StatsEnv = Pick<Env, "DB" | "HOUSE_PROVIDERS" | "FEE_BPS" | "DEV_SHARE_BPS" | "VERIFIER_ACCOUNTS"> & { CUSP_PROGRAM_ID?: string };

const DAY = 86_400_000;
/** A day is kept once it has been over this long: an answer that ran past midnight is recorded by then. */
const SETTLE_MS = 3_600_000;
/** Timings kept per model, provider and day. A busier day keeps an even spread of them. */
const SAMPLES = 5_000;
const FEED = 40;
const MIN_P95 = 20;

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const startOf = (day: string) => Date.parse(`${day}T00:00:00Z`);
/** An x402 payer is recorded as `x402:<wallet>`. */
const walletOf = (account: string) => account.replace(/^x402:/, "");
const modeOf = (account: string): PayMode => (account.startsWith("x402:") ? "x402" : account.startsWith("chan:") ? "channel" : "credits");

/* ---------- a day of requests ---------- */

interface DayGroup {
  model: string;
  provider: string;
  mode: PayMode;
  cusp: boolean;
  n: number;
  ok: number;
  in: number;
  out: number;
  cached: number;
  receipts: number;
  billed: number;
  earned: number;
}
interface DaySamples {
  model: string;
  provider: string;
  first: number[];
  whole: number[];
  gateway: number[];
}
/** One UTC day (`stats_days.body`). `lat` holds users' answered requests only. */
export interface DayBody {
  groups: DayGroup[];
  lat: DaySamples[];
  buyers: { users: string[]; cusp: string[] };
  warm: number;
}
const emptyDay = (): DayBody => ({ groups: [], lat: [], buyers: { users: [], cusp: [] }, warm: 0 });

/** CUSP's own request: flagged so (src/traffic.ts), or sent by a wallet in ops_wallets. */
const CUSP_SQL = "(traffic IS NOT NULL OR replace(account, 'x402:', '') IN (SELECT account FROM ops_wallets))";
const DAY_SQL = "date(created_at / 1000, 'unixepoch')";

export function thin(xs: number[], max = SAMPLES): number[] {
  const s = [...xs].sort((a, b) => a - b);
  return s.length <= max ? s : Array.from({ length: max }, (_, i) => s[Math.round((i * (s.length - 1)) / (max - 1))]!);
}

/** The days from `since` on, straight from the requests. */
async function readDays(db: D1Database, since: number): Promise<Map<string, DayBody>> {
  const [groups, buyers, warm, lat] = await Promise.all([
    db
      .prepare(
        `SELECT ${DAY_SQL} AS day, model, COALESCE(provider, '') AS provider, CASE WHEN account LIKE 'x402:%' THEN 'x402' WHEN account LIKE 'chan:%' THEN 'channel' ELSE 'credits' END AS mode, ${CUSP_SQL} AS cusp,
           COUNT(*) AS n, SUM(status = 'ok') AS ok, SUM(CASE WHEN status = 'ok' THEN COALESCE(prompt_tokens, 0) ELSE 0 END) AS tin, SUM(CASE WHEN status = 'ok' THEN COALESCE(completion_tokens, 0) ELSE 0 END) AS tout,
           SUM(CASE WHEN status = 'ok' THEN COALESCE(cached_tokens, 0) ELSE 0 END) AS cached, SUM(receipt_hash IS NOT NULL) AS receipts,
           SUM(CAST(COALESCE(billed_micro, '0') AS INTEGER)) AS billed, SUM(CAST(COALESCE(provider_micro, '0') AS INTEGER)) AS earned
         FROM requests WHERE created_at >= ? AND traffic IS NOT 'warm' GROUP BY 1, 2, 3, 4, 5`,
      )
      .bind(since)
      .all<Omit<DayGroup, "in" | "out" | "cusp"> & { day: string; tin: number; tout: number; cusp: number }>(),
    db.prepare(`SELECT DISTINCT ${DAY_SQL} AS day, account, ${CUSP_SQL} AS cusp FROM requests WHERE created_at >= ? AND traffic IS NOT 'warm'`).bind(since).all<{ day: string; account: string; cusp: number }>(),
    db.prepare(`SELECT ${DAY_SQL} AS day, COUNT(*) AS n FROM requests WHERE created_at >= ? AND traffic = 'warm' GROUP BY 1`).bind(since).all<{ day: string; n: number }>(),
    db
      .prepare(`SELECT ${DAY_SQL} AS day, model, COALESCE(provider, '') AS provider, ttft_ms, latency_ms, gw_ttft_ms FROM requests WHERE created_at >= ? AND status = 'ok' AND NOT ${CUSP_SQL}`)
      .bind(since)
      .all<{ day: string; model: string; provider: string; ttft_ms: number | null; latency_ms: number | null; gw_ttft_ms: number | null }>(),
  ]);
  const days = new Map<string, DayBody>();
  const at = (day: string) => days.get(day) ?? days.set(day, emptyDay()).get(day)!;
  for (const { day, tin, tout, cusp, ...g } of groups.results) at(day).groups.push({ ...g, in: tin, out: tout, cusp: !!cusp });
  for (const b of buyers.results) at(b.day).buyers[b.cusp ? "cusp" : "users"].push(b.account);
  for (const w of warm.results) at(w.day).warm = w.n;
  for (const r of lat.results) {
    const d = at(r.day);
    let s = d.lat.find((x) => x.model === r.model && x.provider === r.provider);
    if (!s) d.lat.push((s = { model: r.model, provider: r.provider, first: [], whole: [], gateway: [] }));
    if (r.ttft_ms !== null) s.first.push(r.ttft_ms);
    if (r.latency_ms !== null) s.whole.push(r.latency_ms);
    if (r.gw_ttft_ms !== null) s.gateway.push(r.gw_ttft_ms);
  }
  for (const d of days.values()) for (const s of d.lat) Object.assign(s, { first: thin(s.first), whole: thin(s.whole), gateway: thin(s.gateway) });
  return days;
}

/** Every day since the first request: ended days as kept, the rest from the requests; days that have ended are kept now. */
export async function requestDays(db: D1Database, now: number): Promise<Map<string, DayBody>> {
  const first = (await db.prepare("SELECT MIN(created_at) AS at FROM requests").first<{ at: number | null }>())?.at;
  const out = new Map<string, DayBody>();
  if (first == null) return out;
  for (const r of (await db.prepare("SELECT day, body FROM stats_days").all<{ day: string; body: string }>()).results) out.set(r.day, JSON.parse(r.body) as DayBody);
  let since = startOf(dayOf(first));
  while (since + DAY <= now && out.has(dayOf(since))) since += DAY;
  const fresh = await readDays(db, since);
  const keep: D1PreparedStatement[] = [];
  for (let t = since; t <= now; t += DAY) {
    const day = dayOf(t);
    const body = fresh.get(day) ?? emptyDay();
    out.set(day, body);
    if (t + DAY + SETTLE_MS <= now) keep.push(db.prepare("INSERT OR REPLACE INTO stats_days (day, body) VALUES (?, ?)").bind(day, JSON.stringify(body)));
  }
  if (keep.length) await db.batch(keep);
  return out;
}

/* ---------- sums ---------- */

const split = (): Split => ({ users: 0, cusp: 0 });
const total = (s: Split): Total => ({ ...s, total: s.users + s.cusp });
const add = (s: Split, cusp: boolean, n: number) => void (s[cusp ? "cusp" : "users"] += n);
const money = (m: { users: bigint; cusp: bigint }): Money => ({ users: m.users.toString(), cusp: m.cusp.toString(), total: (m.users + m.cusp).toString() });
const purse = () => ({ users: 0n, cusp: 0n });
const pay = (m: { users: bigint; cusp: bigint }, cusp: boolean, v: string | number | bigint | null) => void (m[cusp ? "cusp" : "users"] += BigInt(v ?? 0));
const rate = (ok: number, n: number) => (n ? ok / n : null);

/** The median as src/network.ts takes it (the middle one or two), and the nearest-rank p95. */
export function latencyOf(xs: number[]): Latency {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  if (!n) return { p50_ms: null, p95_ms: null, n };
  return { p50_ms: Math.round((s[Math.floor((n - 1) / 2)]! + s[Math.floor(n / 2)]!) / 2), p95_ms: n >= MIN_P95 ? s[Math.ceil(0.95 * n) - 1]! : null, n };
}

/** Our own test nodes were named after the network stage, which public pages and answers do not mention. Others' names stay as they are. */
const publicName = (name: string, own: boolean) => (own ? name.replace(/\s*\b(?:devnet|testnet)\b/gi, "").trim() : name);

/* ---------- everything else ---------- */

interface TxRow {
  signature: string;
  at: number;
  slot: number | null;
  ok: number;
  kind: string;
  signer: string | null;
  amount: string | null;
  cusp: boolean;
}

const NOTES: Record<string, string> = {
  split: "Users are people using CUSP. CUSP is our own checks, tests, demo wallets and nodes. What cannot be told apart is counted as CUSP’s.",
  requests: "Every request the gateway recorded. Succeeded means it answered. Requests sent to keep a model warm are counted on their own and nowhere else.",
  tokens: "Tokens of answered requests, as billed.",
  money: "USDC on Solana. Billed is what buyers were charged; it goes to the provider, the CUSP fee and the model’s developer.",
  latency: "Users’ answered requests only. First token and whole answer are timed and signed by the provider; end to end is the gateway’s own clock. p95 is shown from 20 requests on.",
  onchain: "Every finalized transaction of the CUSP program, plus top-ups, payment channel transactions, provider grants and referral payouts the gateway recorded. Rent, fees and SOL are not in the USDC figures.",
  wallets: "A wallet is counted once it signs in, pays for a request, tops up or signs a CUSP transaction. A wallet that never sent a request and signed up from the same network as our test wallets is counted as CUSP’s.",
  wallet_types: "The wallet app used to sign in, counted per wallet. Recorded only since this page went live.",
  uptime: "How often a provider was online when the gateway looked, every 5 minutes. Recorded only since this page went live.",
  days: "Days are UTC. Today is still running.",
};

const list = async <T>(db: D1Database, sql: string, ...args: unknown[]) => (await db.prepare(sql).bind(...args).all<T>()).results;

export async function buildStats(env: StatsEnv, now: number): Promise<StatsBody> {
  const db = env.DB;
  const days = await requestDays(db, now);
  const [chain, deposits, settled, grants, payouts, anchors, faucet, reports] = await Promise.all([
    list<{ signature: string; slot: number; at: number; ok: number; kind: string | null; signer: string | null; amount_micro: string | null }>(db, "SELECT signature, slot, at, ok, kind, signer, amount_micro FROM chain_txs ORDER BY rowid"),
    list<{ signature: string; account: string; amount_micro: string; slot: number; at: number }>(db, "SELECT signature, account, amount_micro, slot, COALESCE(block_time * 1000, created_at) AS at FROM deposits WHERE credited_at IS NOT NULL"),
    list<{ signature: string; kind: string; leg: number; at: number; amount_micro: string | null }>(db, "SELECT signature, kind, leg, at, amount_micro FROM settlements"),
    list<{ signature: string; provider: string; at: number; usdc_micro: string }>(db, "SELECT signature, provider, at, usdc_micro FROM provider_funds WHERE signature IS NOT NULL"),
    list<{ signature: string; payee: string; at: number; amount_micro: number }>(db, "SELECT signature, payee, paid_at AS at, amount_micro FROM referral_payouts WHERE paid_at IS NOT NULL AND signature IS NOT NULL"),
    list<{ at: number; n: number }>(db, "SELECT posted_at AS at, count AS n FROM anchors WHERE kind = 'receipts' AND signature IS NOT NULL"),
    list<{ account: string; at: number; amount_micro: string }>(db, "SELECT account, at, amount_micro FROM faucet_claims"),
    list<{ day: string; kind: string; n: number }>(db, "SELECT date(at / 1000, 'unixepoch') AS day, kind, COUNT(*) AS n FROM verifier_reports GROUP BY 1, 2"),
  ]);
  const [accounts, internal, ops, signins, keys, registered, live, seenUp, state, community] = await Promise.all([
    list<{ id: string; at: number; shared: number }>(db, "SELECT id, created_at AS at, (ip_hash IS NOT NULL AND ip_hash IN (SELECT ip_hash FROM accounts WHERE id IN (SELECT account FROM internal_accounts))) AS shared FROM accounts"),
    list<{ account: string }>(db, "SELECT account FROM internal_accounts"),
    list<{ account: string }>(db, "SELECT account FROM ops_wallets"),
    list<{ day: string; account: string; wallet_type: WalletType }>(db, "SELECT day, account, wallet_type FROM wallet_signins"),
    list<{ account: string; agent: number }>(db, "SELECT account, (register_tx IS NOT NULL) AS agent FROM api_keys WHERE revoked_at IS NULL"),
    list<{ provider: string; name: string; status: string; stake_micro: string }>(db, "SELECT provider, name, status, stake_micro FROM chain_providers"),
    list<{ provider: string; name: string; operator: string; signer: string; model: string; online: number }>(db, "SELECT provider, name, operator, signer, model, (connected = 1 AND last_seen > ?) AS online FROM endpoints", now - STALE_MS),
    list<{ day: string; provider: string; checks: number; online: number }>(db, "SELECT day, provider, checks, online FROM provider_uptime"),
    db.prepare("SELECT at FROM stats_state WHERE key = 'chain'").first<{ at: number }>(),
    db.prepare("SELECT COUNT(*) AS n FROM community_models").first<{ n: number }>(),
  ]);
  const house = houseProviders(env as Env);

  /* Whose wallet is whose. */
  const cuspWallets = new Set<string>([...internal, ...ops].map((r) => walletOf(r.account)));
  for (const h of house) if (h.operator === "cusp") cuspWallets.add(h.provider);
  for (const e of live) if (e.operator === "cusp") cuspWallets.add(e.provider); // a house node of an earlier configuration too
  for (const a of env.VERIFIER_ACCOUNTS?.split(",") ?? []) if (a.trim()) cuspWallets.add(walletOf(a.trim()));
  for (const t of chain) if (t.signer && t.kind && OPERATOR_KINDS.has(t.kind)) cuspWallets.add(t.signer);
  const bought = { users: new Set<string>(), cusp: new Set<string>() };
  for (const d of days.values()) for (const side of ["users", "cusp"] as const) for (const a of d.buyers[side]) bought[side].add(walletOf(a));
  for (const w of bought.cusp) if (!bought.users.has(w)) cuspWallets.add(w);
  for (const a of accounts) if (a.shared && !bought.users.has(a.id)) cuspWallets.add(a.id);
  const ours = (wallet: string | null) => wallet === null || cuspWallets.has(walletOf(wallet));

  /* Every transaction, once. */
  const txs = new Map<string, TxRow>();
  const put = (t: TxRow) => void (txs.has(t.signature) || txs.set(t.signature, t));
  for (const t of chain) put({ signature: t.signature, at: t.at, slot: t.slot, ok: t.ok, kind: t.kind ?? "unread", signer: t.signer, amount: t.ok ? t.amount_micro : null, cusp: ours(t.signer) });
  for (const d of deposits) put({ signature: d.signature, at: d.at, slot: d.slot, ok: 1, kind: "deposit", signer: d.account, amount: d.amount_micro, cusp: ours(d.account) });
  const CHANNEL: Record<string, string> = { opened: "channel_opened", settled: "channel_settled", distributed: "channel_distributed", sealed_without_voucher: "channel_closed" };
  // A settlement does not say whose channel it was, so it is never shown as a user's.
  for (const s of settled) put({ signature: s.signature, at: s.at, slot: null, ok: 1, kind: CHANNEL[s.kind] ?? `channel_${s.kind}`, signer: null, amount: s.amount_micro, cusp: true });
  for (const g of grants) put({ signature: g.signature, at: g.at, slot: null, ok: 1, kind: "provider_grant", signer: g.provider, amount: g.usdc_micro, cusp: ours(g.provider) });
  for (const p of payouts) put({ signature: p.signature, at: p.at, slot: null, ok: 1, kind: "referral_payout", signer: p.payee, amount: String(p.amount_micro), cusp: ours(p.payee) });
  const all = [...txs.values()];

  /* The USDC each kind of payment moved. */
  const moves: { key: MovedKey; at: number; cusp: boolean; micro: string }[] = [
    ...deposits.map((d) => ({ key: "deposits" as const, at: d.at, cusp: ours(d.account), micro: d.amount_micro })),
    ...settled.filter((s) => s.kind !== "sealed_without_voucher" && s.amount_micro).map((s) => ({ key: s.leg === 1 ? ("buyers_settled" as const) : s.kind === "opened" ? ("provider_channels" as const) : ("providers_paid" as const), at: s.at, cusp: true, micro: s.amount_micro! })),
    ...grants.map((g) => ({ key: "provider_grants" as const, at: g.at, cusp: ours(g.provider), micro: g.usdc_micro })),
    ...payouts.map((p) => ({ key: "referral_payouts" as const, at: p.at, cusp: ours(p.payee), micro: String(p.amount_micro) })),
    ...chain.flatMap((t) => {
      const key = t.kind === "register_provider" || t.kind === "add_stake" ? ("stakes" as const) : t.kind === "fund_dev_vaults" ? ("dev_vaults" as const) : null;
      return key && t.ok && t.amount_micro ? [{ key, at: t.at, cusp: ours(t.signer), micro: t.amount_micro }] : [];
    }),
  ];

  /* The days each wallet did something. */
  const activity = new Map<string, Set<string>>();
  const mark = (wallet: string | null, day: string) => {
    if (!wallet || wallet.startsWith("chan:")) return;
    const w = walletOf(wallet);
    (activity.get(w) ?? activity.set(w, new Set()).get(w)!).add(day);
  };
  for (const a of accounts) if (!a.id.includes(":")) mark(a.id, dayOf(a.at));
  for (const [day, d] of days) for (const a of [...d.buyers.users, ...d.buyers.cusp]) mark(a, day);
  for (const t of chain) mark(t.signer, dayOf(t.at));
  for (const d of deposits) mark(d.account, dayOf(d.at));
  for (const s of signins) mark(s.account, s.day);
  const wallets = [...activity].map(([wallet, on]) => ({ wallet, cusp: ours(wallet), on: [...on].sort() }));

  const online = new Set(live.filter((e) => e.online).map((e) => e.provider));
  const names = new Map<string, string>([...live.map((e) => [e.provider, e.name] as const), ...house.map((h) => [h.provider, h.name] as const), ...registered.map((p) => [p.provider, p.name] as const)]);
  const today = dayOf(now);
  const launch = chain[0] ?? null;
  const firstDay = [...days.keys(), ...(launch ? [dayOf(launch.at)] : []), today].sort()[0]!;

  const range = (from: string): RangeStats => {
    const within = (day: string) => day >= from && day <= today;
    const req = split(), ok = split(), tin = split(), tout = split(), cached = split(), receipts = split();
    const billed = purse(), earned = purse();
    const modes: Record<PayMode, Split> = { credits: split(), x402: split(), channel: split() };
    const buyers = { users: new Set<string>(), cusp: new Set<string>() };
    const lat = { first: [] as number[], whole: [] as number[], gateway: [] as number[] };
    interface Group { requests: Split; ok: Split; tokens: Split; billed: bigint; earned: bigint; first: number[]; whole: number[] }
    const byModel = new Map<string, Group>(), byProvider = new Map<string, Group>();
    const group = (m: Map<string, Group>, k: string) => m.get(k) ?? m.set(k, { requests: split(), ok: split(), tokens: split(), billed: 0n, earned: 0n, first: [], whole: [] }).get(k)!;
    let warm = 0;
    for (const [day, d] of days) {
      if (!within(day)) continue;
      warm += d.warm;
      for (const side of ["users", "cusp"] as const) for (const a of d.buyers[side]) buyers[side].add(walletOf(a));
      for (const g of d.groups) {
        add(req, g.cusp, g.n), add(ok, g.cusp, g.ok), add(tin, g.cusp, g.in), add(tout, g.cusp, g.out), add(cached, g.cusp, g.cached), add(receipts, g.cusp, g.receipts), add(modes[g.mode], g.cusp, g.n);
        pay(billed, g.cusp, g.billed), pay(earned, g.cusp, g.earned);
        for (const x of [group(byModel, g.model), ...(g.provider ? [group(byProvider, g.provider)] : [])]) {
          add(x.requests, g.cusp, g.n), add(x.ok, g.cusp, g.ok), add(x.tokens, g.cusp, g.in + g.out);
          x.billed += BigInt(g.billed), (x.earned += BigInt(g.earned));
        }
      }
      for (const s of d.lat) {
        lat.first.push(...s.first), lat.whole.push(...s.whole), lat.gateway.push(...s.gateway);
        for (const x of [group(byModel, s.model), ...(s.provider ? [group(byProvider, s.provider)] : [])]) x.first.push(...s.first), x.whole.push(...s.whole);
      }
    }
    const shares = { users: splitMargin(billed.users - earned.users, fees(env as Env)), cusp: splitMargin(billed.cusp - earned.cusp, fees(env as Env)) };

    const claims = split(), claimed = purse();
    for (const f of faucet) if (within(dayOf(f.at))) add(claims, ours(f.account), 1), pay(claimed, ours(f.account), f.amount_micro);

    const tx = split(), kinds = new Map<string, Split>(), newProviders = split();
    let failed = 0;
    for (const t of all) {
      if (!within(dayOf(t.at))) continue;
      add(tx, t.cusp, 1);
      add(kinds.get(t.kind) ?? kinds.set(t.kind, split()).get(t.kind)!, t.cusp, 1);
      if (!t.ok) failed++;
      else if (t.kind === "register_provider") add(newProviders, t.cusp, 1);
    }
    const rows = new Map<MovedKey, { count: number; micro: { users: bigint; cusp: bigint } }>();
    const moved = purse();
    for (const m of moves) {
      if (!within(dayOf(m.at))) continue;
      const r = rows.get(m.key) ?? rows.set(m.key, { count: 0, micro: purse() }).get(m.key)!;
      r.count++, pay(r.micro, m.cusp, m.micro), pay(moved, m.cusp, m.micro);
    }
    const roots = anchors.filter((a) => within(dayOf(a.at)));

    const seen = split();
    let active = 0, fresh = 0;
    for (const w of wallets) {
      if (!w.on.some(within)) continue;
      add(seen, w.cusp, 1);
      if (w.cusp) continue;
      active++;
      if (w.on[0]! >= from) fresh++;
    }
    const types = new Map<WalletType, Set<string>>();
    for (const s of signins) if (within(s.day) && !ours(s.account)) (types.get(s.wallet_type) ?? types.set(s.wallet_type, new Set()).get(s.wallet_type)!).add(s.account);
    const checked = (kind: string) => reports.reduce((n, r) => n + (r.kind === kind && within(r.day) ? r.n : 0), 0);

    const up = new Map<string, { checks: number; online: number }>();
    for (const u of seenUp) {
      if (!within(u.day)) continue;
      const x = up.get(u.provider) ?? up.set(u.provider, { checks: 0, online: 0 }).get(u.provider)!;
      x.checks += u.checks, (x.online += u.online);
    }
    const ids = new Set([...registered.map((p) => p.provider), ...house.map((h) => h.provider), ...byProvider.keys()]);
    const most = (a: { requests: Split }, b: { requests: Split }) => b.requests.users - a.requests.users || b.requests.cusp - a.requests.cusp;

    return {
      from,
      to: today,
      gateway: {
        requests: total(req),
        succeeded: total(ok),
        success_rate: rate(ok.users, req.users),
        tokens: { input: tin, output: tout, cached, total: total({ users: tin.users + tout.users, cusp: tin.cusp + tout.cusp }) },
        billed: money(billed),
        provider_earnings: money(earned),
        cusp_fee: money({ users: shares.users.fees, cusp: shares.cusp.fees }),
        model_developers: money({ users: shares.users.dev, cusp: shares.cusp.dev }),
        paid_with: modes,
        receipts_signed: total(receipts),
        latency: { first_token: latencyOf(lat.first), whole_answer: latencyOf(lat.whole), end_to_end: latencyOf(lat.gateway) },
        buyers: { users: buyers.users.size, cusp: buyers.cusp.size },
        keep_warm: warm,
        free_credits_claimed: { claims: total(claims), micro: money(claimed) },
      },
      onchain: {
        transactions: { ...total(tx), failed },
        by_kind: [...kinds].map(([kind, s]) => ({ kind, ...total(s) })).sort((a, b) => b.total - a.total || a.kind.localeCompare(b.kind)),
        moved: { rows: [...rows].map(([key, r]) => ({ key, count: r.count, micro: money(r.micro) })).sort((a, b) => Number(BigInt(b.micro.total) - BigInt(a.micro.total))), total: money(moved) },
        receipt_roots: roots.length,
        receipts_anchored: roots.reduce((n, a) => n + a.n, 0),
        providers_registered: newProviders,
      },
      wallets: {
        seen: total(seen),
        active,
        new: fresh,
        returning: active - fresh,
        deposited: new Set(deposits.filter((d) => within(dayOf(d.at)) && !ours(d.account)).map((d) => d.account)).size,
        signed_in_with: [...types].map(([type, s]) => ({ type, wallets: s.size })).sort((a, b) => b.wallets - a.wallets),
      },
      verification: { audits: checked("audit"), admissions: checked("admission"), incidents: checked("incident") },
      models: [...byModel]
        .map(([model, g]) => ({ model, requests: g.requests, tokens: g.tokens, billed_micro: g.billed.toString(), success_rate: rate(g.ok.users, g.requests.users), first_token: latencyOf(g.first), whole_answer: latencyOf(g.whole) }))
        .sort(most),
      providers: [...ids]
        .map((provider) => {
          const g = group(byProvider, provider);
          const p = registered.find((x) => x.provider === provider);
          const u = up.get(provider);
          return {
            provider,
            name: publicName(names.get(provider) ?? provider.slice(0, 8), ours(provider)),
            cusp: ours(provider),
            status: p?.status ?? (house.some((h) => h.provider === provider) || live.some((e) => e.provider === provider && e.operator === "cusp") ? "house" : "unregistered"),
            online: online.has(provider),
            uptime: u?.checks ? u.online / u.checks : null,
            uptime_checks: u?.checks ?? 0,
            requests: g.requests,
            tokens: g.tokens,
            earned_micro: g.earned.toString(),
            stake_micro: p?.stake_micro ?? null,
            first_token: latencyOf(g.first),
            whole_answer: latencyOf(g.whole),
          };
        })
        .sort((a, b) => most(a, b) || Number(b.online) - Number(a.online) || a.name.localeCompare(b.name)),
    };
  };

  const standing = registered.filter((p) => p.status !== "exiting");
  const count = (xs: string[]) => xs.reduce((s, x) => (add(s, ours(x), 1), s), split());
  const staked = purse();
  for (const p of registered) pay(staked, ours(p.provider), p.stake_micro);
  const dayTx = new Map<string, Split>();
  for (const t of all) add(dayTx.get(dayOf(t.at)) ?? dayTx.set(dayOf(t.at), split()).get(dayOf(t.at))!, t.cusp, 1);
  const daily: StatsBody["daily"] = [];
  for (let t = startOf(firstDay); t <= now; t += DAY) {
    const day = dayOf(t);
    const requests = split(), tokens = split();
    for (const g of days.get(day)?.groups ?? []) add(requests, g.cusp, g.n), add(tokens, g.cusp, g.in + g.out);
    daily.push({ day, requests, tokens, transactions: dayTx.get(day) ?? split(), new_wallets: wallets.filter((w) => !w.cusp && w.on[0] === day).length });
  }
  const back = (n: number) => [firstDay, dayOf(now - (n - 1) * DAY)].sort()[1]!;

  return {
    generated_at: new Date(now).toISOString(),
    program_id: env.CUSP_PROGRAM_ID ?? CUSP_V2_PROGRAM,
    launch: launch ? { at: new Date(launch.at).toISOString(), slot: launch.slot, signature: launch.signature } : null,
    chain: { read_at: state ? new Date(state.at).toISOString() : null, unread: chain.filter((t) => t.kind === null).length },
    now: {
      providers: { registered: count(standing.map((p) => p.provider)), online: count([...online]) },
      nodes_online: new Set(live.filter((e) => e.online).map((e) => e.signer)).size,
      endpoints_online: live.filter((e) => e.online).length,
      models_online: new Set(live.filter((e) => e.online).map((e) => e.model)).size,
      models_listed: CATALOG.length,
      community_models: community?.n ?? 0,
      staked: money(staked),
      api_keys: total(count(keys.map((k) => k.account))),
      agents_on_chain: keys.filter((k) => k.agent).length,
      accounts: total(count(accounts.map((a) => a.id))),
      wallet_types_since: signins.map((s) => s.day).sort()[0] ?? null,
      uptime_since: seenUp.map((u) => u.day).sort()[0] ?? null,
    },
    ranges: { all: range(firstDay), "30d": range(back(30)), "7d": range(back(7)) },
    daily,
    feed: all
      .sort((a, b) => b.at - a.at)
      .slice(0, FEED)
      .map((t) => ({ signature: t.signature, at: t.at, slot: t.slot, kind: t.kind, signer: t.signer, amount_micro: t.amount, ok: !!t.ok, cusp: t.cusp })),
    notes: NOTES,
  };
}
