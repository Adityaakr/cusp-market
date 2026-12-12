/**
 * Chain mode (NEXT_PUBLIC_CUSP_MODE=chain): the app's CuspClient on the CUSP
 * Anchor program (`protocol/programs/cusp`) through `@cusp/sdk`, with
 * redemption through the CUSP gateway (`gateway/`).
 *
 * Reads come from one snapshot of program accounts (config, models, providers,
 * blocks, listings) plus the program's event log, refreshed every few seconds
 * and after every write. Writes sign with the connected wallet. A small keeper
 * runs while a wallet is connected, so the app moves auctions along the way
 * the local market does: it clears auctions whose reveal phase is over, settles
 * the bids on them and settles blocks whose grace period is over. All of those
 * instructions are permissionless.
 *
 * Unit boundary: the program speaks micro-USDC (bigint), micro-USDC per 1M
 * tokens, whole tokens (bigint) and unix seconds; the app speaks USDC numbers,
 * USDC per 1M, token numbers and ms.
 */
import { BorshCoder, EventParser } from "@anchor-lang/core";
import {
  CUSP_IDL,
  Connection,
  CuspGatewaySession,
  CuspTxError,
  GatewayError,
  PublicKey,
  buildManifest,
  createCuspClient,
  manifestHash,
  signingKeyFromSecret,
  type BlockPhase,
  type BlockView,
  type ConfigView,
  type CuspClient as SdkClient,
  type ListingView,
  type ModelView,
  type ProviderManifest,
  type ProviderView,
  type SealedBid,
  type SignedReceipt,
  type SessionState,
  type Voucher,
  type VoucherStore,
} from "@cusp/sdk";
import type { AgentRegistryReading } from "@cusp/sdk/agent-registry";
import { registerModels } from "./models";
import { MONTH_CODES } from "./seed";
import type {
  Activity,
  ActivityKind,
  Address,
  Ask,
  Bid,
  Block,
  BlockStatus,
  Channel,
  CuspClient,
  CuspSigner,
  CurvePoint,
  Fill,
  Holding,
  MarketStats,
  ModelUsage,
  Provider,
  Receipt,
  ReceiptCheck,
  SlashEvent,
  TxResult,
} from "./types";

export const CHAIN_RPC_URL = process.env.NEXT_PUBLIC_SOLANA_RPC_URL ?? "http://127.0.0.1:18899";
export const GATEWAY_URL = process.env.NEXT_PUBLIC_CUSP_GATEWAY_URL ?? "http://127.0.0.1:18080";
const LOCAL_RPC = /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(CHAIN_RPC_URL);
/** The local stack's faucet. Off unless the RPC is local or a faucet URL is set: other clusters have none. */
export const FAUCET_URL = process.env.NEXT_PUBLIC_CUSP_FAUCET_URL ?? (LOCAL_RPC ? "http://127.0.0.1:18090/faucet" : "");

/** Auction phases for blocks listed from the app: short, so a demo runs end to end in minutes. */
/** Set to point the app at a CUSP deployment other than the SDK's default program ID. */
const PROGRAM_ID = process.env.NEXT_PUBLIC_CUSP_PROGRAM_ID ? new PublicKey(process.env.NEXT_PUBLIC_CUSP_PROGRAM_ID) : undefined;
export const COMMIT_SECS = Number(process.env.NEXT_PUBLIC_CUSP_COMMIT_SECS ?? 180);
export const REVEAL_SECS = Number(process.env.NEXT_PUBLIC_CUSP_REVEAL_SECS ?? 120);

const REFRESH_MS = 3000;
const MICRO = 1_000_000;

const usd = (v: bigint | number) => Number(v) / MICRO;
const num = (v: bigint | number) => Number(v);
const micro = (dollars: number) => BigInt(Math.round(dollars * MICRO));
const ms = (secs: number) => secs * 1000;
const ym = (yyyymm: number) => `${Math.floor(yyyymm / 100)}-${String(yyyymm % 100).padStart(2, "0")}`;
const b58 = (k: PublicKey) => k.toBase58();

/** Short code for a model id: "cusp-stub/llama-3.3-70b-instruct" is "L70". */
function modelCode(modelId: string): string {
  const name = modelId.split("/").pop() ?? modelId;
  const size = name.match(/(\d+)b\b/i)?.[1] ?? "";
  return `${name[0]?.toUpperCase() ?? "M"}${size}`;
}

/** Three letters from the provider's name, so block symbols stay unique across providers ("ATL0"). */
function providerTag(s: { providers: ProviderView[] }, provider: PublicKey): string {
  const name = s.providers.find((p) => p.address.equals(provider))?.name ?? provider.toBase58();
  return name.replace(/[^a-z]/gi, "").slice(0, 3).toUpperCase();
}

/** Anchor's event coder keeps the IDL's names: PascalCase events, snake_case fields. */
function camel(name: string): string {
  return name.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase()).replace(/^[A-Z]/, (c) => c.toLowerCase());
}

export class ChainUnavailableError extends Error {}

/** A program event as the app keeps it. Field values are strings (pubkeys, u64s) or numbers. */
type ChainEvent = { name: string; data: Record<string, string | number>; at: number; signature: string };

type Snapshot = {
  chainNow: number;
  config: ConfigView | null;
  models: ModelView[];
  providers: ProviderView[];
  blocks: { v: BlockView; phase: BlockPhase }[];
  listings: ListingView[];
  /** Provider address -> first endpoint of the off-chain manifest the gateway holds for it (none on chain). */
  endpoints: Map<string, string>;
  /** Provider address -> its Solana Agent Registry (8004) reading, as the gateway last read it. */
  agentRegistry: Map<string, AgentRegistryReading>;
};

/** Receipts carry no block or channel (providers never see either); the gateway's row says which channel paid. */
type GatewayReceiptRow = { at: number; channel: string; block?: string; provider: string; receipt: SignedReceipt };

export type ChainRedeemResult = {
  text: string;
  stub: boolean;
  checks: ReceiptCheck[];
  receipt: Receipt;
};

function friendly(e: unknown): Error {
  if (e instanceof CuspTxError) return new Error(e.code ? `The program refused: ${e.code}` : e.message);
  if (e instanceof GatewayError) {
    const body = e.body as { error?: { message?: string; type?: string; skipped?: { channel: string; reason: string }[] } } | undefined;
    const msg = body?.error?.message ?? `Gateway returned ${e.status}`;
    const skipped = body?.error?.skipped ?? (body as { skipped?: { channel: string; reason: string }[] } | undefined)?.skipped;
    const why = skipped?.length ? ` (${skipped.map((x) => `${x.channel.slice(0, 4)}…: ${x.reason}`).join("; ")})` : "";
    return new Error(msg + why);
  }
  if (e instanceof TypeError && /fetch/i.test(e.message)) {
    return new ChainUnavailableError("Cannot reach the local CUSP stack. Start it with `npm run dev:chain`.");
  }
  return e instanceof Error ? e : new Error(String(e));
}

function eventValue(v: unknown): string | number {
  if (v == null) return "";
  if (typeof v === "number" || typeof v === "string") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof (v as { toBase58?: unknown }).toBase58 === "function") return (v as PublicKey).toBase58();
  return String(v);
}

export class ChainCuspClient implements CuspClient {
  readonly mode = "chain" as const;
  readonly hasFaucet = Boolean(FAUCET_URL);
  readonly network: string;
  readonly connection: Connection;
  private readonly reader: SdkClient;
  private readonly parser: EventParser;
  private listeners = new Set<() => void>();
  private snap: Snapshot | null = null;
  private snapPromise: Promise<Snapshot> | null = null;
  private clockSkew = 0;
  private events: ChainEvent[] = [];
  private lastSig: string | undefined;
  private eventsPromise: Promise<void> | null = null;
  private eventsLoaded = false;
  private eventCacheKey: string | null = null;
  private receiptsCache: { at: number; rows: GatewayReceiptRow[] } | null = null;
  private keeper: CuspSigner | null = null;
  private keeperBusy = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private ownerCache = new Map<string, { at: number; value: Promise<unknown> }>();
  /** Last error reaching the stack; the UI shows it. */
  lastError: string | null = null;

  constructor(rpcUrl = CHAIN_RPC_URL) {
    this.connection = new Connection(rpcUrl, "confirmed");
    this.reader = createCuspClient({ connection: this.connection, programId: PROGRAM_ID });
    // Two web3.js copies (the SDK's and Anchor's) share the PublicKey shape.
    this.parser = new EventParser(this.reader.programId as never, new BorshCoder(CUSP_IDL as never));
    const host = rpcUrl.replace(/^https?:\/\//, "").replace(/\/$/, "");
    this.network = /^(127\.0\.0\.1|localhost)(:|$)/.test(host) ? `Local validator · ${host}` : `Solana · ${host}`;
    if (typeof window !== "undefined") {
      this.timer = setInterval(() => void this.tick(), REFRESH_MS);
      void this.tick();
    }
  }

  // ---------------------------------------------------------------- plumbing

  now(): number {
    return Date.now() + this.clockSkew;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The keeper signs permissionless cranks; the app sets it to the connected wallet. */
  setKeeper(signer: CuspSigner | null) {
    this.keeper = signer?.wallet ? signer : null;
  }

  dispose() {
    if (this.timer) clearInterval(this.timer);
  }

  private emit() {
    for (const l of this.listeners) l();
  }

  private invalidate() {
    this.snap = null;
    this.ownerCache.clear();
    this.receiptsCache = null;
  }

  private async tick() {
    try {
      this.invalidate();
      await Promise.all([this.snapshot(), this.syncEvents()]);
      this.lastError = null;
      await this.runKeeper();
    } catch (e) {
      this.lastError = friendly(e).message;
    }
    this.emit();
  }

  private async snapshot(): Promise<Snapshot> {
    if (this.snap) return this.snap;
    if (!this.snapPromise) {
      this.snapPromise = (async () => {
        const [chainNow, config, models, providers, blocks, listings, manifests, readings] = await Promise.all([
          this.reader.chainTime(),
          this.reader.getConfig().catch(() => null),
          this.reader.listModels(),
          this.reader.listProviders(),
          this.reader.listBlocks(),
          this.reader.listListings(),
          fetch(`${GATEWAY_URL}/cusp/manifests`)
            .then((r) => (r.ok ? (r.json() as Promise<Record<string, ProviderManifest>>) : {}))
            .catch(() => ({}) as Record<string, ProviderManifest>),
          fetch(`${GATEWAY_URL}/cusp/agent-registry`)
            .then((r) => (r.ok ? (r.json() as Promise<Record<string, AgentRegistryReading>>) : {}))
            .catch(() => ({}) as Record<string, AgentRegistryReading>),
        ]);
        const endpoints = new Map(Object.entries(manifests).map(([provider, m]) => [provider, m.endpoints[0] ?? ""]));
        this.clockSkew = ms(chainNow) - Date.now();
        const phased = await Promise.all(blocks.map(async (v) => ({ v, phase: await this.reader.blockPhase(v, chainNow) })));
        registerModels(models.map((m) => m.modelId));
        const snap: Snapshot = { chainNow, config, models, providers, blocks: phased, listings, endpoints, agentRegistry: new Map(Object.entries(readings)) };
        this.snap = snap;
        return snap;
      })().finally(() => (this.snapPromise = null));
    }
    return this.snapPromise;
  }

  /**
   * Reads the program's transactions since the last sync and keeps their events. Events are cached in
   * localStorage per ledger (keyed by genesis hash), since RPC nodes prune old transaction history.
   */
  private async syncEvents(): Promise<void> {
    if (this.eventsPromise) return this.eventsPromise;
    this.eventsPromise = (async () => {
      if (!this.eventsLoaded) this.loadEventCache(await this.connection.getGenesisHash().catch(() => ""));
      const sigs: Awaited<ReturnType<Connection["getSignaturesForAddress"]>> = [];
      let before: string | undefined;
      for (let page = 0; page < 20; page++) {
        const got = await this.connection.getSignaturesForAddress(this.reader.programId, { until: this.lastSig, before, limit: 1000 }, "confirmed");
        sigs.push(...got);
        if (got.length < 1000) break;
        before = got[got.length - 1].signature;
      }
      if (sigs.length === 0) return;
      const fresh: ChainEvent[] = [];
      const ok = sigs.filter((s) => !s.err);
      for (let i = 0; i < ok.length; i += 50) {
        const batch = ok.slice(i, i + 50);
        const txs = await this.connection.getTransactions(
          batch.map((s) => s.signature),
          { maxSupportedTransactionVersion: 0, commitment: "confirmed" },
        );
        txs.forEach((tx, j) => {
          const logs = tx?.meta?.logMessages;
          if (!logs) return;
          const at = ms(tx?.blockTime ?? batch[j].blockTime ?? Math.floor(Date.now() / 1000));
          for (const ev of this.parser.parseLogs(logs)) {
            const data: Record<string, string | number> = {};
            for (const [k, v] of Object.entries(ev.data as Record<string, unknown>)) data[camel(k)] = eventValue(v);
            fresh.push({ name: camel(ev.name), data, at, signature: batch[j].signature });
          }
        });
      }
      this.lastSig = sigs[0].signature;
      // Newest first, like the signatures.
      this.events = [...fresh, ...this.events].slice(0, 5000);
      this.saveEventCache();
    })().finally(() => (this.eventsPromise = null));
    return this.eventsPromise;
  }

  private loadEventCache(genesis: string) {
    this.eventsLoaded = true;
    this.eventCacheKey = genesis ? `cusp.chain.events.${genesis}.${this.reader.programId.toBase58()}` : null;
    if (!this.eventCacheKey || typeof localStorage === "undefined") return;
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k?.startsWith("cusp.chain.events.") && k !== this.eventCacheKey) localStorage.removeItem(k);
      }
      const raw = localStorage.getItem(this.eventCacheKey);
      if (!raw) return;
      const saved = JSON.parse(raw) as { lastSig?: string; events?: ChainEvent[] };
      if (saved.lastSig && Array.isArray(saved.events)) {
        this.lastSig = saved.lastSig;
        this.events = saved.events;
      }
    } catch {
      /* a bad cache only costs a re-read */
    }
  }

  private saveEventCache() {
    if (!this.eventCacheKey || typeof localStorage === "undefined") return;
    try {
      localStorage.setItem(this.eventCacheKey, JSON.stringify({ lastSig: this.lastSig, events: this.events }));
    } catch {
      /* storage full: keep going from memory */
    }
  }

  private cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.ownerCache.get(key);
    if (hit && Date.now() - hit.at < REFRESH_MS) return hit.value as Promise<T>;
    const value = load();
    this.ownerCache.set(key, { at: Date.now(), value });
    value.catch(() => this.ownerCache.delete(key));
    return value;
  }

  private writer(signer: CuspSigner): SdkClient {
    if (!signer.wallet) throw new Error("This wallet cannot sign Solana transactions.");
    return createCuspClient({
      connection: this.connection,
      programId: PROGRAM_ID,
      wallet: {
        publicKey: new PublicKey(signer.publicKey),
        signTransaction: (tx) => signer.wallet!.signTransaction(tx),
        signAllTransactions: (txs) => signer.wallet!.signAllTransactions(txs),
      },
    });
  }

  /** Runs a write, then refreshes everything so the UI reads the new state. */
  private async tx<T>(fn: () => Promise<{ value: T; signature: string }>): Promise<TxResult<T>> {
    try {
      const r = await fn();
      this.invalidate();
      await Promise.all([this.snapshot(), this.syncEvents()]).catch(() => undefined);
      this.emit();
      return r;
    } catch (e) {
      throw friendly(e);
    }
  }

  private async runKeeper() {
    const k = this.keeper;
    if (!k || this.keeperBusy || !this.snap) return;
    this.keeperBusy = true;
    try {
      const c = this.writer(k);
      let changed = false;
      for (const { v, phase } of this.snap.blocks) {
        if (phase === "clearing") {
          await c.clearAuction(v.address).then(() => (changed = true), () => undefined);
        } else if (phase === "settling") {
          await c.settleBlock(v.address).then(() => (changed = true), () => undefined);
        }
      }
      // Bids on cleared or cancelled blocks that were never settled: mint the claims won, refund the rest.
      if (changed) {
        this.invalidate();
        await Promise.all([this.snapshot(), this.syncEvents()]);
      }
      const fresh = await this.snapshot();
      for (const { v } of fresh.blocks) {
        if (v.state === "bidding" || v.bidsSettled >= v.bidsCommitted) continue;
        for (const bidder of this.biddersOf(b58(v.address))) {
          const bid = await this.reader.getBid(v.address, new PublicKey(bidder)).catch(() => null);
          if (bid) await c.settleBid(v.address, new PublicKey(bidder)).then(() => (changed = true), () => undefined);
        }
      }
      if (changed) {
        this.invalidate();
        await Promise.all([this.snapshot(), this.syncEvents()]);
      }
    } finally {
      this.keeperBusy = false;
    }
  }

  private biddersOf(block: string): string[] {
    return [...new Set(this.events.filter((e) => e.name === "bidCommitted" && e.data.block === block).map((e) => String(e.data.bidder)))];
  }

  // ---------------------------------------------------------------- mapping

  private modelName(s: Snapshot, model: PublicKey | string): string {
    const key = typeof model === "string" ? model : b58(model);
    return s.models.find((m) => b58(m.address) === key)?.modelId ?? key.slice(0, 8);
  }

  private status(v: BlockView, phase: BlockPhase): BlockStatus {
    switch (phase) {
      case "commit":
        return "commit";
      case "reveal":
      case "clearing":
        return "reveal";
      case "settled":
        return "settled";
      case "cancelled":
        return "unsold";
      default:
        return v.sold > 0n ? "delivering" : "unsold";
    }
  }

  private toBlock(s: Snapshot, v: BlockView, phase: BlockPhase): Block {
    const model = this.modelName(s, v.model);
    const listed = this.events.find((e) => e.name === "blockListed" && e.data.block === b58(v.address));
    const cleared = v.clearedAt > 0 && v.clearingPrice > 0n;
    return {
      id: b58(v.address),
      providerId: b58(v.provider),
      mint: `c${modelCode(model)}-${MONTH_CODES[(v.deliveryMonth % 100) - 1] ?? "M"}${String(Math.floor(v.deliveryMonth / 100)).slice(2)}-${providerTag(s, v.provider)}${num(v.blockId)}`,
      mintAddress: b58(v.claimMint),
      model,
      quantity: num(v.quantity),
      deliveryMonth: ym(v.deliveryMonth),
      minTpm: num(v.minTpm),
      reservePrice: usd(v.reservePrice),
      spotPrice: null,
      bondShare: (s.config?.bondBps ?? 2000) / 10_000,
      status: this.status(v, phase),
      createdAt: listed?.at ?? ms(v.commitEnd) - ms(COMMIT_SECS),
      commitEndsAt: ms(v.commitEnd),
      revealEndsAt: ms(v.revealEnd),
      windowStartsAt: ms(v.windowStart),
      windowEndsAt: ms(v.windowEnd),
      clearingPrice: cleared ? usd(v.clearingPrice) : null,
      sold: num(v.sold),
      delivered: num(v.delivered),
      bidCount: v.bidsCommitted,
      ledger: {
        proceeds: usd(v.proceeds),
        advancePaid: usd(v.advancePaid),
        escrowHeld: usd(v.proceeds - v.advancePaid),
        escrowReleased: usd(v.escrowReleased),
        feesPaid: usd(v.feePaid),
        bondLocked: usd(v.bondLocked),
        refunded: usd(v.refundsPaid),
        penaltyPaid: usd(v.penaltyPart),
      },
    };
  }

  private toProvider(s: Snapshot, p: ProviderView): Provider {
    const id = b58(p.address);
    const models = [...new Set(s.blocks.filter((b) => b58(b.v.provider) === id).map((b) => this.modelName(s, b.v.model)))];
    const owed = p.tokensDelivered + p.tokensMissed;
    const slashEvents: SlashEvent[] = this.events
      .filter((e) => e.name === "blockSettled" && e.data.provider === id && Number(e.data.slashed) > 0)
      .map((e) => {
        const b = s.blocks.find((x) => b58(x.v.address) === e.data.block)?.v;
        return {
          blockId: String(e.data.block),
          at: e.at,
          undeliveredTokens: Number(e.data.missed),
          refund: b ? usd(b.refundPart) : usd(BigInt(e.data.refundPool)),
          penalty: b ? usd(b.penaltyPart) : usd(BigInt(e.data.slashed)),
        };
      });
    const samples = num(p.latencySamples);
    return {
      id,
      owner: b58(p.authority),
      name: p.name,
      endpoint: s.endpoints.get(id) ?? "",
      models,
      bond: usd(p.bondTotal),
      bondLocked: usd(p.bondLocked),
      attestation: false,
      status: p.blocksSlashed > 0 ? "slashed" : "active",
      registeredAt: ms(p.registeredAt),
      score: p.score.rated ? p.score.score : null,
      agentRegistry: s.agentRegistry.get(id),
      record: {
        deliveredShare: owed > 0n ? Number(p.tokensDelivered) / Number(owed) : 1,
        uptime: p.probesTotal > 0n ? Number(p.probesOk) / Number(p.probesTotal) : 1,
        latencyP50Ms: samples > 0 ? Math.round(num(p.latencyMsSum) / samples) : 0,
        latencyP95Ms: p.latencyMsMax,
        spotChecksRun: p.spotChecksPassed + p.spotChecksFailed,
        spotChecksPassed: p.spotChecksPassed,
        loggingSince: ms(p.registeredAt),
        slashEvents,
        probesRun: num(p.probesTotal),
        latencySamples: samples,
        tokensOwed: num(owed),
        latencyStat: "mean-max",
      },
    };
  }

  private toAsk(l: ListingView): Ask {
    return { id: b58(l.address), blockId: b58(l.block), seller: b58(l.seller), quantity: num(l.remaining), price: usd(l.price), createdAt: ms(l.listedAt) };
  }

  // ---------------------------------------------------------------- reads

  async getMarketStats(): Promise<MarketStats> {
    const s = await this.snapshot();
    const blocks = s.blocks.map((b) => b.v);
    const live = s.blocks.filter((b) => b.v.sold > 0n && ["delivery", "grace", "settling"].includes(b.phase));
    return {
      openAuctions: s.blocks.filter((b) => b.phase === "commit" || b.phase === "reveal" || b.phase === "clearing").length,
      liveBlocks: live.length,
      primaryVolume: usd(blocks.reduce((a, b) => a + b.proceeds, 0n)),
      resaleVolume: usd(blocks.reduce((a, b) => a + b.resaleUsdc, 0n)),
      tokensSold: num(blocks.reduce((a, b) => a + b.sold, 0n)),
      tokensDelivered: num(blocks.reduce((a, b) => a + b.delivered, 0n)),
      escrowHeld: usd(live.reduce((a, b) => a + (b.v.proceeds - b.v.advancePaid - b.v.escrowReleased), 0n)),
      bondsPosted: usd(s.providers.reduce((a, p) => a + p.bondTotal, 0n)),
      feesCollected: usd(s.config?.feesCollected ?? 0n),
      avgDiscount: null,
    };
  }

  async listProviders(): Promise<Provider[]> {
    const s = await this.snapshot();
    return s.providers.map((p) => this.toProvider(s, p));
  }

  async getProvider(id: string): Promise<Provider | null> {
    return (await this.listProviders()).find((p) => p.id === id) ?? null;
  }

  async getProviderByOwner(owner: Address): Promise<Provider | null> {
    return (await this.listProviders()).find((p) => p.owner === owner) ?? null;
  }

  async listBlocks(filter: { status?: BlockStatus[]; providerId?: string } = {}): Promise<Block[]> {
    const s = await this.snapshot();
    return s.blocks
      .map((b) => this.toBlock(s, b.v, b.phase))
      .filter((b) => (!filter.status || filter.status.includes(b.status)) && (!filter.providerId || b.providerId === filter.providerId))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  async getBlock(id: string): Promise<Block | null> {
    return (await this.listBlocks()).find((b) => b.id === id) ?? null;
  }

  async getCurve(): Promise<CurvePoint[]> {
    const rows = await this.reader.getCurve();
    return rows.map((r) => ({
      model: r.modelId,
      deliveryMonth: ym(r.deliveryMonth),
      clearing: r.primaryPrice > 0n ? usd(r.primaryPrice) : null,
      resale: r.resalePrice > 0n ? usd(r.resalePrice) : null,
      spot: null,
      volume: num(r.primaryVolume),
    }));
  }

  async listAsks(blockId?: string): Promise<Ask[]> {
    const s = await this.snapshot();
    return s.listings
      .filter((l) => l.remaining > 0n && (!blockId || b58(l.block) === blockId))
      .map((l) => this.toAsk(l))
      .sort((a, b) => a.price - b.price);
  }

  async listFills(blockId?: string): Promise<Fill[]> {
    await this.syncEvents();
    return this.events
      .filter((e) => e.name === "resaleFilled" && (!blockId || e.data.block === blockId))
      .map((e) => ({
        id: `${e.signature}:${e.data.listing}`,
        blockId: String(e.data.block),
        askId: String(e.data.listing),
        seller: String(e.data.seller),
        buyer: String(e.data.buyer),
        quantity: Number(e.data.qty),
        price: Number(e.data.price) / MICRO,
        fee: Number(e.data.fee) / MICRO,
        at: e.at,
      }));
  }

  getUsdcBalance(owner: Address): Promise<number> {
    return this.cached(`usdc:${owner}`, async () => usd(await this.reader.usdcBalance(new PublicKey(owner)).catch(() => 0n)));
  }

  async listHoldings(owner: Address): Promise<Holding[]> {
    const s = await this.snapshot();
    const channels = await this.listChannels(owner);
    return this.cached(`holdings:${owner}`, async () => {
      const ownerKey = new PublicKey(owner);
      const cleared = s.blocks.filter((b) => b.v.sold > 0n && b.v.clearedAt > 0);
      const out: Holding[] = [];
      for (const { v } of cleared) {
        const id = b58(v.address);
        const amount = num(await this.reader.claimBalance(ownerKey, v.address).catch(() => 0n));
        const inChannels = channels.filter((c) => c.blockId === id && c.status !== "closed").reduce((a, c) => a + c.deposit - c.spent, 0);
        const listed = s.listings.filter((l) => b58(l.block) === id && b58(l.seller) === owner).reduce((a, l) => a + num(l.remaining), 0);
        if (amount + inChannels + listed === 0) continue;
        out.push({ blockId: id, owner, amount, inChannels, listed, costBasis: this.costBasis(owner, id, usd(v.clearingPrice)) });
      }
      return out;
    });
  }

  /** What the owner paid per 1M for claims of a block: auction wins and resale buys, volume weighted. */
  private costBasis(owner: string, block: string, clearing: number): number {
    let tokens = 0;
    let paid = 0;
    for (const e of this.events) {
      if (e.data.block !== block) continue;
      if (e.name === "bidSettled" && e.data.bidder === owner && Number(e.data.claims) > 0) {
        tokens += Number(e.data.claims);
        paid += Number(e.data.paid) / MICRO;
      } else if (e.name === "resaleFilled" && e.data.buyer === owner) {
        tokens += Number(e.data.qty);
        paid += Number(e.data.cost) / MICRO;
      }
    }
    return tokens > 0 ? (paid / tokens) * 1_000_000 : clearing;
  }

  async listBids(filter: { owner?: Address; blockId?: string }): Promise<Bid[]> {
    const s = await this.snapshot();
    await this.syncEvents();
    const blocks = s.blocks.filter((b) => !filter.blockId || b58(b.v.address) === filter.blockId);
    const out: Bid[] = [];
    for (const { v } of blocks) {
      const block = b58(v.address);
      const bidders = filter.owner ? [filter.owner] : this.biddersOf(block);
      for (const bidder of bidders) {
        const committed = this.events.find((e) => e.name === "bidCommitted" && e.data.block === block && e.data.bidder === bidder);
        if (!committed) continue;
        const revealed = this.events.find((e) => e.name === "bidRevealed" && e.data.block === block && e.data.bidder === bidder);
        const settled = this.events.find((e) => e.name === "bidSettled" && e.data.block === block && e.data.bidder === bidder);
        const account = settled ? null : await this.reader.getBid(v.address, new PublicKey(bidder)).catch(() => null);
        const claims = Number(settled?.data.claims ?? 0);
        const qty = Number(revealed?.data.qty ?? 0);
        let status: Bid["status"] = revealed ? "revealed" : "committed";
        if (settled) status = !revealed ? "expired" : claims === 0 ? "lost" : claims < qty ? "partial" : "won";
        else if (v.state !== "bidding" && !revealed) status = "expired";
        out.push({
          id: `${block}:${bidder}`,
          blockId: block,
          bidder,
          commitment: account?.commitment ?? "",
          deposit: Number(committed.data.deposit) / MICRO,
          committedAt: committed.at,
          revealed: revealed ? { price: Number(revealed.data.price) / MICRO, quantity: qty } : undefined,
          status,
          filled: claims,
          paid: Number(settled?.data.paid ?? 0) / MICRO,
          refunded: Number(settled?.data.refunded ?? 0) / MICRO,
        });
      }
    }
    return out.sort((a, b) => b.committedAt - a.committedAt);
  }

  listChannels(owner: Address): Promise<Channel[]> {
    return this.cached(`channels:${owner}`, async () => {
      const s = await this.snapshot();
      const dispute = s.config?.channelDisputeSecs ?? 0;
      const rows = await this.reader.listChannels({ owner: new PublicKey(owner) });
      const open: Channel[] = rows.map((c) => ({
        id: b58(c.address),
        owner,
        blockId: b58(c.block),
        deposit: num(c.deposited),
        spent: num(c.settled + c.missed),
        nonce: 0,
        sessionKey: b58(c.signer),
        openedAt: ms(c.openedAt),
        status: c.closeRequestedAt > 0 ? "closing" : "open",
        closableAt: c.closeRequestedAt > 0 ? ms(c.closeRequestedAt + dispute) : undefined,
      }));
      // Closed channels are gone from chain; their events remain.
      const closed: Channel[] = this.events
        .filter((e) => e.name === "channelClosed" && !open.some((c) => c.id === e.data.channel))
        .flatMap((e) => {
          const opened = this.events.find((o) => o.name === "channelOpened" && o.data.channel === e.data.channel && o.data.owner === owner);
          if (!opened) return [];
          return [
            {
              id: String(e.data.channel),
              owner,
              blockId: String(opened.data.block),
              deposit: Number(opened.data.deposited),
              spent: Number(opened.data.deposited) - Number(e.data.returned) - Number(e.data.burned),
              nonce: 0,
              sessionKey: String(opened.data.signer),
              openedAt: opened.at,
              closedAt: e.at,
              status: "closed" as const,
            },
          ];
        });
      return [...open, ...closed];
    });
  }

  private async gatewayReceipts(): Promise<GatewayReceiptRow[]> {
    if (this.receiptsCache && Date.now() - this.receiptsCache.at < REFRESH_MS) return this.receiptsCache.rows;
    const rows = (await fetch(`${GATEWAY_URL}/cusp/receipts`).then((r) => r.json())) as GatewayReceiptRow[];
    this.receiptsCache = { at: Date.now(), rows };
    return rows;
  }

  private toReceipt(row: GatewayReceiptRow, owner: string, clearing: number): Receipt {
    const r = row.receipt.receipt;
    return {
      id: `rcp_${r.nonce.slice(0, 16)}`,
      channelId: row.channel,
      blockId: row.block ?? r.block ?? "",
      providerId: r.provider,
      owner,
      model: r.model,
      promptTokens: r.promptTokens,
      completionTokens: r.completionTokens,
      totalTokens: r.totalTokens,
      latencyMs: r.latencyMs,
      nonce: 0,
      cumulative: 0,
      voucherSignature: "",
      gatewaySignature: row.receipt.signature,
      gatewayKey: r.signer,
      verification: { spotChecked: false, spotCheckPassed: null, attested: false, modelDigest: r.weightsHash },
      released: (r.totalTokens * clearing) / 1_000_000,
      at: row.at,
    };
  }

  async listReceipts(filter: { owner?: Address; providerId?: string; limit?: number }): Promise<Receipt[]> {
    const s = await this.snapshot();
    let rows = await this.gatewayReceipts().catch(() => [] as GatewayReceiptRow[]);
    const ownerOf = new Map<string, string>();
    for (const e of this.events) if (e.name === "channelOpened") ownerOf.set(String(e.data.channel), String(e.data.owner));
    if (filter.owner) {
      const mine = new Set((await this.listChannels(filter.owner)).map((c) => c.id));
      rows = rows.filter((r) => mine.has(r.channel));
    }
    if (filter.providerId) rows = rows.filter((r) => r.provider === filter.providerId);
    const price = (block: string | null) => usd(s.blocks.find((b) => b58(b.v.address) === block)?.v.clearingPrice ?? 0n);
    return rows
      .slice()
      .reverse()
      .slice(0, filter.limit ?? 50)
      .map((r) => this.toReceipt(r, ownerOf.get(r.channel) ?? "", price(r.block ?? r.receipt.receipt.block)));
  }

  async listModelUsage(): Promise<ModelUsage[]> {
    const s = await this.snapshot();
    const receipts = await this.gatewayReceipts().catch(() => [] as GatewayReceiptRow[]);
    return s.models.map((m) => {
      const blocks = s.blocks.filter((b) => b58(b.v.model) === b58(m.address));
      return {
        model: m.modelId,
        developer: `${b58(m.developer).slice(0, 4)}…${b58(m.developer).slice(-4)}`,
        developerAddress: b58(m.developer),
        devShareBps: m.devShareBps,
        devEarned: usd(m.devEarned),
        tokensRedeemed: num(m.tokensDelivered),
        tokensSold: num(m.tokensSold),
        requests: receipts.filter((r) => r.receipt.receipt.model === m.modelId).length,
        providers: new Set(blocks.map((b) => b58(b.v.provider))).size,
      };
    });
  }

  async listActivity(limit = 30): Promise<Activity[]> {
    const s = await this.snapshot();
    await this.syncEvents();
    const short = (a: unknown) => {
      const t = String(a);
      return `${t.slice(0, 4)}…${t.slice(-4)}`;
    };
    const blockName = (id: unknown) => {
      const b = s.blocks.find((x) => b58(x.v.address) === id);
      return b ? this.toBlock(s, b.v, b.phase).mint : short(id);
    };
    const providerName = (id: unknown) => s.providers.find((p) => b58(p.address) === id)?.name ?? short(id);
    const tok = (v: unknown) => `${Math.round(Number(v) / 1_000_000).toLocaleString("en-US")}M`;
    const money = (v: unknown) => `$${(Number(v) / MICRO).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const per = (v: unknown) => `$${(Number(v) / MICRO).toFixed(4)}`;
    const out: Activity[] = [];
    for (const e of this.events) {
      const d = e.data;
      let kind: ActivityKind | null = null;
      let text = "";
      switch (e.name) {
        case "providerRegistered":
          kind = "register";
          text = `${providerName(d.provider)} posted a ${money(d.bond)} bond and joined`;
          break;
        case "blockListed":
          kind = "list";
          text = `${providerName(d.provider)} listed ${tok(d.quantity)} tokens as ${blockName(d.block)}`;
          break;
        case "bidCommitted":
          kind = "commit";
          text = `Sealed bid on ${blockName(d.block)} with a ${money(d.deposit)} deposit`;
          break;
        case "bidRevealed":
          kind = "reveal";
          text = `Bid revealed on ${blockName(d.block)}`;
          break;
        case "auctionCleared":
          kind = "clear";
          text = `${blockName(d.block)} cleared at ${per(d.clearingPrice)} per 1M, ${tok(d.sold)} sold`;
          break;
        case "channelOpened":
          kind = "channel-open";
          text = `Channel opened on ${blockName(d.block)} with ${tok(d.deposited)} tokens`;
          break;
        case "voucherSettled":
          kind = "redeem";
          text = `Vouchers settled on ${blockName(d.block)}: ${Number(d.delivered).toLocaleString("en-US")} tokens delivered${Number(d.escrowReleased) > 0 ? `, ${money(d.escrowReleased)} released to the provider` : ""}`;
          break;
        case "channelClosed":
          kind = "channel-close";
          text = `Channel closed, ${tok(d.returned)} returned`;
          break;
        case "resaleListed":
          kind = "ask";
          text = `${tok(d.qty)} of ${blockName(d.block)} offered at ${per(d.price)}`;
          break;
        case "resaleFilled":
          kind = "fill";
          text = `${tok(d.qty)} of ${blockName(d.block)} resold at ${per(d.price)}`;
          break;
        case "blockSettled":
          kind = Number(d.slashed) > 0 ? "slash" : "settle";
          text =
            Number(d.slashed) > 0
              ? `${blockName(d.block)} settled: ${tok(d.missed)} missed, ${money(d.slashed)} taken from the bond`
              : `${blockName(d.block)} settled, fully delivered`;
          break;
      }
      if (!kind) continue;
      out.push({ id: `${e.signature}:${e.name}:${out.length}`, kind, at: e.at, text, signature: e.signature, blockId: typeof d.block === "string" ? d.block : undefined });
      if (out.length >= limit) break;
    }
    return out;
  }

  // ---------------------------------------------------------------- writes

  async registerProvider(signer: CuspSigner, input: { name: string; endpoint: string; bond: number }): Promise<TxResult<Provider>> {
    return this.tx(async () => {
      // The wallet doubles as the receipt key: a provider node run with this wallet signs receipts. The endpoint goes
      // in the provider's off-chain manifest; the chain holds its hash, and the gateway routes by it.
      const key = new PublicKey(signer.publicKey);
      const manifest = buildManifest({ provider: key, name: input.name, endpoints: [input.endpoint], receiptSigners: [key], statementSigner: key });
      const r = await this.writer(signer).registerProvider({ name: input.name, manifestHash: manifestHash(manifest), receiptSigners: [key], bond: micro(input.bond) });
      const posted = await fetch(`${GATEWAY_URL}/cusp/manifests`, { method: "POST", body: JSON.stringify(manifest) }).catch(() => null);
      if (!posted?.ok) throw new Error("Registered on chain, but the gateway did not accept the provider manifest; post it to /cusp/manifests to be routed.");
      this.invalidate();
      return { value: (await this.getProvider(b58(r.provider)))!, signature: r.signature };
    });
  }

  async addBond(signer: CuspSigner, providerId: string, amount: number): Promise<TxResult<Provider>> {
    return this.tx(async () => {
      const r = await this.writer(signer).topUpBond(micro(amount));
      this.invalidate();
      return { value: (await this.getProvider(providerId))!, signature: r.signature };
    });
  }

  async listBlock(
    signer: CuspSigner,
    input: { model: string; quantity: number; deliveryMonth: string; minTpm: number; reservePrice: number },
  ): Promise<TxResult<Block>> {
    return this.tx(async () => {
      const now = await this.reader.chainTime();
      const [y, m] = input.deliveryMonth.split("-").map(Number);
      const monthStart = Math.floor(Date.UTC(y, m - 1, 1) / 1000);
      const monthEnd = Math.floor(Date.UTC(y, m, 1) / 1000);
      const commitEnd = now + COMMIT_SECS;
      const revealEnd = commitEnd + REVEAL_SECS;
      const windowStart = Math.max(revealEnd, monthStart);
      const windowEnd = Math.max(monthEnd, windowStart + 3600);
      const r = await this.writer(signer).listBlock({
        model: input.model,
        quantity: BigInt(Math.round(input.quantity)),
        reservePrice: micro(input.reservePrice),
        minTpm: BigInt(Math.round(input.minTpm)),
        deliveryMonth: y * 100 + m,
        commitEnd,
        revealEnd,
        windowStart,
        windowEnd,
      });
      this.invalidate();
      return { value: (await this.getBlock(b58(r.block)))!, signature: r.signature };
    });
  }

  async commitBid(signer: CuspSigner, input: { blockId: string; price: number; quantity: number; deposit: number }): Promise<TxResult<Bid>> {
    return this.tx(async () => {
      const r = await this.writer(signer).commitBid({
        block: new PublicKey(input.blockId),
        price: micro(input.price),
        qty: BigInt(Math.round(input.quantity)),
        deposit: micro(input.deposit),
      });
      return {
        signature: r.signature,
        value: {
          id: `${input.blockId}:${signer.publicKey}`,
          blockId: input.blockId,
          bidder: signer.publicKey,
          commitment: r.sealed.commitment,
          salt: r.sealed.salt,
          deposit: input.deposit,
          committedAt: Date.now(),
          status: "committed",
          filled: 0,
          paid: 0,
          refunded: 0,
        },
      };
    });
  }

  async revealBid(signer: CuspSigner, input: { bidId: string; price: number; quantity: number; salt: string }): Promise<TxResult<Bid>> {
    return this.tx(async () => {
      const [block] = input.bidId.split(":");
      const sealed: SealedBid = {
        block,
        bidder: signer.publicKey,
        price: micro(input.price).toString(),
        qty: String(Math.round(input.quantity)),
        deposit: "0",
        salt: input.salt,
        commitment: "",
      };
      const r = await this.writer(signer).revealBid(sealed);
      await this.syncEvents();
      const bid = (await this.listBids({ owner: signer.publicKey, blockId: block }))[0];
      return { value: bid, signature: r.signature };
    });
  }

  async crankAuction(blockId: string): Promise<TxResult<Block>> {
    if (!this.keeper) throw new Error("Connect a wallet to move the auction along.");
    return this.tx(async () => {
      const r = await this.writer(this.keeper!).clearAuction(new PublicKey(blockId));
      this.invalidate();
      await this.snapshot();
      await this.runKeeper();
      return { value: (await this.getBlock(blockId))!, signature: r.signature };
    });
  }

  async placeAsk(signer: CuspSigner, input: { blockId: string; quantity: number; price: number }): Promise<TxResult<Ask>> {
    return this.tx(async () => {
      const r = await this.writer(signer).listResale({ block: new PublicKey(input.blockId), qty: BigInt(Math.round(input.quantity)), price: micro(input.price) });
      const l = await this.reader.getListing(r.listing);
      return {
        value: l ? this.toAsk(l) : { id: b58(r.listing), blockId: input.blockId, seller: signer.publicKey, quantity: input.quantity, price: input.price, createdAt: Date.now() },
        signature: r.signature,
      };
    });
  }

  async cancelAsk(signer: CuspSigner, askId: string): Promise<TxResult<null>> {
    return this.tx(async () => ({ value: null, signature: (await this.writer(signer).cancelResale(new PublicKey(askId))).signature }));
  }

  async fillAsk(signer: CuspSigner, input: { askId: string; quantity: number }): Promise<TxResult<Fill>> {
    return this.tx(async () => {
      const l = await this.reader.getListing(new PublicKey(input.askId));
      if (!l) throw new Error("That offer is gone.");
      const qty = BigInt(Math.round(input.quantity));
      const r = await this.writer(signer).buyResale({ listing: l.address, qty, maxPrice: l.price });
      const cost = (Number(qty) * usd(l.price)) / 1_000_000;
      return {
        signature: r.signature,
        value: { id: r.signature, blockId: b58(l.block), askId: input.askId, seller: b58(l.seller), buyer: signer.publicKey, quantity: Number(qty), price: usd(l.price), fee: cost * 0.01, at: Date.now() },
      };
    });
  }

  async openChannel(signer: CuspSigner, input: { blockId: string; quantity: number; sessionKey: Address }): Promise<TxResult<Channel>> {
    return this.tx(async () => {
      const c = this.writer(signer);
      const block = new PublicKey(input.blockId);
      const existing = await this.reader.getChannel(block, new PublicKey(signer.publicKey));
      const amount = BigInt(Math.round(input.quantity));
      // One channel per block and owner: top up an open one (its voucher key stays the same).
      const r = existing ? await c.fundChannel({ block, amount }) : await c.openChannel({ block, amount, signer: new PublicKey(input.sessionKey) });
      this.invalidate();
      await this.syncEvents();
      const ch = (await this.listChannels(signer.publicKey)).find((x) => x.blockId === input.blockId && x.status !== "closed")!;
      return { value: ch, signature: r.signature };
    });
  }

  async closeChannel(signer: CuspSigner, channelId: string): Promise<TxResult<Channel>> {
    return this.tx(async () => {
      const c = this.writer(signer);
      const ch = await this.reader.getChannelAt(new PublicKey(channelId));
      if (!ch) throw new Error("That channel is already closed.");
      const s = await this.snapshot();
      const b = s.blocks.find((x) => b58(x.v.address) === b58(ch.block));
      let signature: string;
      if (b?.v.state === "settled") {
        if (ch.missed > 0n && !ch.refundPaid) await c.claimRefund(ch.block);
        signature = (await c.closeChannel(ch.block)).signature;
      } else if (ch.closeRequestedAt === 0) {
        signature = (await c.requestCloseChannel(ch.block)).signature;
      } else {
        const ready = ch.closeRequestedAt + (s.config?.channelDisputeSecs ?? 0);
        if (s.chainNow < ready) throw new Error(`Closing: unspent claims can be withdrawn after ${new Date(ms(ready)).toLocaleTimeString()}.`);
        signature = (await c.closeChannel(ch.block)).signature;
      }
      this.invalidate();
      await this.syncEvents();
      const after = (await this.listChannels(signer.publicKey)).find((x) => x.id === channelId);
      return {
        value: after ?? { id: channelId, owner: signer.publicKey, blockId: b58(ch.block), deposit: 0, spent: 0, nonce: 0, sessionKey: b58(ch.signer), openedAt: 0, status: "closed" },
        signature,
      };
    });
  }

  async submitReceipt(): Promise<TxResult<Receipt>> {
    throw new Error("In chain mode the gateway settles vouchers on chain; use redeem().");
  }

  async settleBlock(blockId: string): Promise<TxResult<Block>> {
    if (!this.keeper) throw new Error("Connect a wallet to settle.");
    return this.tx(async () => {
      const r = await this.writer(this.keeper!).settleBlock(new PublicKey(blockId));
      return { value: (await this.getBlock(blockId))!, signature: r.signature };
    });
  }

  async requestUsdc(owner: Address, amount: number): Promise<TxResult<number>> {
    if (!this.hasFaucet) throw new Error("This cluster has no faucet: fund the wallet with USDC directly.");
    return this.tx(async () => {
      const r = await fetch(FAUCET_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ owner, usdc: amount, sol: 2 }) });
      if (!r.ok) throw new Error(`Faucet returned ${r.status}`);
      const j = (await r.json().catch(() => ({}))) as { signature?: string; signatures?: string[] };
      this.invalidate();
      return { value: await this.getUsdcBalance(owner), signature: j.signature ?? j.signatures?.[0] ?? "faucet" };
    });
  }

  /** A wallet with no SOL and no USDC gets local faucet funds once, like local mode's welcome grant. */
  async welcome(owner: Address): Promise<number | null> {
    if (!this.hasFaucet) return null;
    const key = new PublicKey(owner);
    const [sol, usdcBal] = await Promise.all([this.connection.getBalance(key).catch(() => 0), this.reader.usdcBalance(key).catch(() => 0n)]);
    if (sol > 0 || usdcBal > 0n) return null;
    return (await this.requestUsdc(owner, 1000)).value;
  }

  /** Registered models, for listing blocks. */
  async listModelIds(): Promise<string[]> {
    return (await this.snapshot()).models.map((m) => m.modelId);
  }

  /** Protocol parameters the forms need. */
  async params(): Promise<{ minBond: number; bondShare: number; disputeSecs: number }> {
    const c = (await this.snapshot()).config;
    return { minBond: usd(c?.minProviderBond ?? 0n), bondShare: (c?.bondBps ?? 2000) / 10_000, disputeSecs: c?.channelDisputeSecs ?? 0 };
  }

  // ---------------------------------------------------------------- gateway

  /**
   * One request through the CUSP gateway, paid from the owner's channel. The SDK's gateway session verifies the
   * provider-signed receipt (signature by the registered receipt key, model, reference weights, request and
   * response hashes, metered tokens) and only then signs the voucher with the channel's session key.
   */
  async redeem(input: {
    owner: Address;
    channelId: string;
    sessionSecret: Uint8Array;
    model: string;
    messages: { role: "user" | "assistant" | "system"; content: string }[];
    maxTokens: number;
  }): Promise<ChainRedeemResult> {
    // The session keeps its own signed vouchers (and requests it sent but has not paid for) in this browser, so a
    // reload resumes from the buyer's latest voucher. A channel address repeats when the same owner reopens on the
    // same block (and across fresh local ledgers), so the store is keyed by the transaction that opened it. A
    // voucher from an earlier channel, signed by another key, fails the session's signature check and is ignored.
    await this.syncEvents();
    const opened = this.events.find((e) => e.name === "channelOpened" && e.data.channel === input.channelId);
    const voucherKey = `${input.channelId}.${opened?.signature ?? this.eventCacheKey ?? "unknown"}`;
    const store: VoucherStore = {
      load: () => {
        const saved = loadVoucher(voucherKey);
        return saved ? { vouchers: saved.voucher ? [saved.voucher] : [], inflight: saved.inflight ?? [] } : null;
      },
      save: (st) => {
        const v = st.vouchers.find((x) => x.channel === input.channelId) ?? null;
        saveVoucher(voucherKey, { cumulative: v?.cumulative ?? "0", voucher: v, inflight: st.inflight });
      },
    };
    const session = new CuspGatewaySession({
      gatewayUrl: GATEWAY_URL,
      owner: new PublicKey(input.owner),
      signer: signingKeyFromSecret(input.sessionSecret),
      verifyWith: this.reader,
      store,
    });
    try {
      const r = await session.chat({ model: input.model, messages: input.messages, max_tokens: input.maxTokens }, { channel: input.channelId });
      const s = await this.snapshot();
      const blockId = (await this.listChannels(input.owner)).find((c) => c.id === r.channel)?.blockId;
      const block = s.blocks.find((b) => b58(b.v.address) === blockId);
      const receipt = this.toReceipt({ at: Date.now(), channel: r.channel, block: blockId, provider: r.receipt.receipt.provider, receipt: r.receipt }, input.owner, usd(block?.v.clearingPrice ?? 0n));
      receipt.cumulative = Number(r.owed);
      receipt.voucherSignature = r.voucher.signature;
      const label: Record<string, string> = {
        signature: "Provider signature",
        "registered signer": "Registered receipt key",
        "reference weights": "Reference weights",
        model: "Model",
        request: "Request hash",
        response: "Response hash",
        "token count": "Token count",
        "metered tokens": "Metered tokens",
      };
      const detail: Record<string, (d: string) => string> = {
        "registered signer": (d) => `matches the provider's on-chain key ${d.slice(0, 4)}…${d.slice(-4)}`,
        "reference weights": (d) => `${d.slice(0, 16)}… matches the model registry`,
        request: () => "sha256 of the request this browser sent",
        response: () => "sha256 of the text this browser received",
        "metered tokens": (d) => `gateway billed ${d} tokens: the lower of its own count and the provider's signed count`,
      };
      const checks: ReceiptCheck[] = r.verification.checks.map((c) => ({
        label: label[c.name] ?? c.name,
        ok: c.ok,
        detail: detail[c.name]?.(c.detail ?? "") ?? c.detail ?? "",
      }));
      checks.push({ label: "Voucher", ok: true, detail: `session key signed ${r.owed.toLocaleString("en-US")} cumulative tokens; the gateway settles it on chain` });
      this.receiptsCache = null;
      setTimeout(() => void this.tick(), 6000);
      const cuspMeta = (r.completion as { cusp?: { stub?: boolean } }).cusp;
      return { text: r.text, stub: Boolean(cuspMeta?.stub ?? /^\[stub\]/.test(r.text)), checks, receipt };
    } catch (e) {
      throw friendly(e);
    }
  }
}

type SavedVoucher = { cumulative: string; voucher: Voucher | null; inflight?: SessionState["inflight"] };

function loadVoucher(key: string): SavedVoucher | null {
  if (typeof window === "undefined") return null;
  try {
    return JSON.parse(window.localStorage.getItem(`cusp.chain.voucher.${key}`) ?? "null");
  } catch {
    return null;
  }
}

function saveVoucher(key: string, v: SavedVoucher) {
  if (typeof window !== "undefined") window.localStorage.setItem(`cusp.chain.voucher.${key}`, JSON.stringify(v));
}

export function createChainClient(): ChainCuspClient {
  return new ChainCuspClient();
}
