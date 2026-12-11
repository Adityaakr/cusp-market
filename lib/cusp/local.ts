/**
 * In-memory CuspClient for local mode (NEXT_PUBLIC_CUSP_MODE=local).
 *
 * Same interface as the chain client, with the protocol rules applied in the
 * browser: sealed commit/reveal auctions cleared at one price, the 30% advance
 * and escrow release per receipt, resale with a 1% fee, payment channels whose
 * vouchers and receipts are checked with real Ed25519 signatures, and
 * settlement that refunds and slashes. State persists in localStorage.
 *
 * Demo participants keep the market moving: they bid, reveal, redeem and resell.
 */
import { bidCommitment, channelAuthMessage, randomSignature, receiptMessage, verify, voucherMessage } from "./crypto";
import { MILLION, clearAuction, deliveryState, discount, resaleProceeds, round6, saleBreakdown, slash, valueOf } from "./math";
import { MODELS, modelInfo } from "./models";
import { STATE_VERSION, addMonths, createSeed, emptyLedger, mintSymbol, monthEnd, monthStart, mulberry32, ymOf, type LocalState } from "./seed";
import type {
  Activity,
  Address,
  Ask,
  Bid,
  Block,
  BlockStatus,
  Channel,
  CommitBidInput,
  CuspClient,
  CuspSigner,
  CurvePoint,
  Fill,
  Holding,
  ListBlockInput,
  MarketStats,
  ModelUsage,
  Provider,
  Receipt,
  RegisterProviderInput,
  RevealBidInput,
  TxResult,
} from "./types";

const STORAGE_KEY = "cusp.local.state";
const COMMIT_MS = 4 * 60_000;
const REVEAL_MS = 2 * 60_000;
export const FAUCET_AMOUNT = 1000;

export class CuspError extends Error {}

const clone = <T,>(x: T): T => structuredClone(x);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class LocalCuspClient implements CuspClient {
  readonly mode = "local" as const;
  readonly network = "Local · in-memory";
  readonly hasFaucet = true;
  private state: LocalState;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private rnd = mulberry32(Date.now() & 0xffffffff);
  private ticks = 0;

  constructor() {
    this.state = this.load() ?? createSeed(Date.now());
  }

  // ---------------------------------------------------------------- lifecycle

  private load(): LocalState | null {
    if (typeof window === "undefined") return null;
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as LocalState;
      return parsed.version === STATE_VERSION ? parsed : null;
    } catch {
      return null;
    }
  }

  /** Save now: tabs share one market, so writes must not wait. */
  private persist() {
    if (typeof window === "undefined") return;
    this.flush();
  }

  private flush = () => {
    try {
      this.state.rev = (this.state.rev ?? 0) + 1;
      const raw = JSON.stringify(this.state);
      this.lastSaved = raw;
      window.localStorage.setItem(STORAGE_KEY, raw);
    } catch {
      /* storage full or blocked: keep running in memory */
    }
  };

  private lastSaved = "";

  /** Another tab wrote the market: adopt its state. */
  private onStorage = (e: StorageEvent) => {
    if (e.key !== STORAGE_KEY || !e.newValue || e.newValue === this.lastSaved) return;
    if (this.adopt(e.newValue)) for (const l of this.listeners) l();
  };

  private adopt(raw: string): boolean {
    try {
      const next = JSON.parse(raw) as LocalState;
      if (next.version !== STATE_VERSION || (next.rev ?? 0) <= (this.state.rev ?? 0)) return false;
      this.state = next;
      return true;
    } catch {
      return false;
    }
  }

  /** Pick up a newer state another tab saved, before changing anything. */
  private adoptNewer() {
    if (typeof window === "undefined") return;
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw && raw !== this.lastSaved) this.adopt(raw);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    if (!this.timer && typeof window !== "undefined") {
      this.timer = setInterval(() => this.tick(), 1000);
      window.addEventListener("storage", this.onStorage);
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0 && this.timer) {
        clearInterval(this.timer);
        this.timer = null;
        window.removeEventListener("storage", this.onStorage);
      }
    };
  }

  private emit() {
    this.persist();
    for (const l of this.listeners) l();
  }

  /** Local clock: wall time plus the dev fast-forward offset. */
  now(): number {
    return Date.now() + this.state.clockOffset;
  }

  /** Dev controls, local mode only. */
  readonly dev = {
    advance: (ms: number) => {
      this.state.clockOffset += ms;
      this.crankAll();
      this.emit();
    },
    reset: () => {
      if (typeof window !== "undefined") window.localStorage.removeItem(STORAGE_KEY);
      this.state = createSeed(Date.now());
      this.emit();
    },
    offset: () => this.state.clockOffset,
  };

  private nextId(prefix: string) {
    this.state.seq += 1;
    return `${prefix}_${this.state.seq.toString(36).padStart(4, "0")}`;
  }

  private log(a: Omit<Activity, "id" | "at"> & { at?: number }) {
    this.state.activity.unshift({ id: this.nextId("act"), at: a.at ?? this.now(), ...a });
    if (this.state.activity.length > 200) this.state.activity.length = 200;
  }

  private async tx<T>(fn: () => T): Promise<TxResult<T>> {
    await wait(220 + Math.round(this.rnd() * 260));
    this.adoptNewer();
    const value = fn();
    this.emit();
    return { value: clone(value), signature: randomSignature() };
  }

  // ---------------------------------------------------------------- helpers

  private block(id: string): Block {
    const b = this.state.blocks.find((x) => x.id === id);
    if (!b) throw new CuspError("Block not found");
    return b;
  }

  private provider(id: string): Provider {
    const p = this.state.providers.find((x) => x.id === id);
    if (!p) throw new CuspError("Provider not found");
    return p;
  }

  private balance(owner: Address) {
    return this.state.balances[owner] ?? 0;
  }

  private credit(owner: Address, amount: number) {
    this.state.balances[owner] = round6(this.balance(owner) + amount);
  }

  private debit(owner: Address, amount: number) {
    if (this.balance(owner) + 1e-9 < amount) {
      throw new CuspError(`Not enough USDC: need ${amount.toFixed(2)}, have ${this.balance(owner).toFixed(2)}`);
    }
    this.credit(owner, -amount);
  }

  private holding(owner: Address, blockId: string, create = false): Holding | undefined {
    let h = this.state.holdings.find((x) => x.owner === owner && x.blockId === blockId);
    if (!h && create) {
      h = { owner, blockId, amount: 0, inChannels: 0, listed: 0, costBasis: 0 };
      this.state.holdings.push(h);
    }
    return h;
  }

  private addClaims(owner: Address, blockId: string, amount: number, price: number) {
    const h = this.holding(owner, blockId, true)!;
    const total = h.amount + h.inChannels + h.listed;
    h.costBasis = total + amount > 0 ? round6((h.costBasis * total + price * amount) / (total + amount)) : price;
    h.amount += amount;
  }

  private isBot(a: Address) {
    return this.state.bots.includes(a);
  }

  private redeemable(b: Block, now = this.now()) {
    return b.status === "delivering" && now >= b.windowStartsAt && now <= b.windowEndsAt;
  }

  /** Recompute provider bond locks from its live blocks. */
  private relock(p: Provider) {
    const live = this.state.blocks.filter((b) => b.providerId === p.id);
    p.bondLocked = round6(
      live.reduce((s, b) => {
        if (b.status === "delivering") return s + b.ledger.bondLocked;
        if (b.status === "commit" || b.status === "reveal") return s + valueOf(b.quantity, (b.spotPrice ?? 0)) * b.bondShare;
        return s;
      }, 0),
    );
  }

  /** Apply delivered tokens to a block: release escrow, pay the provider, take the fee. */
  private applyDelivery(b: Block, tokens: number): number {
    const before = b.ledger.escrowReleased;
    b.delivered = Math.min(b.sold, b.delivered + tokens);
    const d = deliveryState(b.sold, b.clearingPrice!, b.delivered);
    const gross = round6(d.escrowReleased - before);
    const feeDue = round6(d.feeAccrued - b.ledger.feesPaid);
    const feeNow = round6(Math.max(0, Math.min(feeDue, gross)));
    b.ledger.escrowReleased = d.escrowReleased;
    b.ledger.feesPaid = round6(b.ledger.feesPaid + feeNow);
    this.state.feesCollected = round6(this.state.feesCollected + feeNow);
    const p = this.provider(b.providerId);
    this.credit(p.owner, round6(gross - feeNow));
    return gross;
  }

  // ---------------------------------------------------------------- clock + keeper

  private tick() {
    this.ticks++;
    this.adoptNewer();
    let changed = this.crankAll();
    if (this.ticks % 5 === 0) changed = this.simulate() || changed;
    if (changed) this.emit();
  }

  /** Permissionless keeper: advance every auction whose deadline passed. */
  private crankAll(): boolean {
    let changed = false;
    const now = this.now();
    for (const b of this.state.blocks) {
      if (b.status === "commit" && now >= b.commitEndsAt) {
        this.toReveal(b);
        changed = true;
      }
      if (b.status === "reveal" && now >= b.revealEndsAt) {
        this.clear(b);
        changed = true;
      }
    }
    return changed;
  }

  private toReveal(b: Block) {
    b.status = "reveal";
    for (const bid of this.state.bids.filter((x) => x.blockId === b.id && x.status === "committed")) {
      const sealed = this.state.botReveals[bid.id];
      if (sealed) {
        bid.revealed = sealed;
        bid.status = "revealed";
      }
    }
  }

  private clear(b: Block) {
    const bids = this.state.bids.filter((x) => x.blockId === b.id);
    const revealed = bids.filter((x) => x.status === "revealed" && x.revealed);
    const result = clearAuction(
      revealed.map((x) => ({ id: x.id, price: x.revealed!.price, quantity: x.revealed!.quantity, at: x.committedAt })),
      b.quantity,
      b.reservePrice,
    );
    const p = this.provider(b.providerId);
    for (const bid of bids) {
      if (bid.status === "committed") {
        bid.status = "expired";
        bid.refunded = bid.deposit;
        this.credit(bid.bidder, bid.deposit);
        continue;
      }
      const fill = result.fills.find((f) => f.id === bid.id);
      const filled = fill?.filled ?? 0;
      bid.filled = filled;
      bid.paid = result.clearingPrice ? valueOf(filled, result.clearingPrice) : 0;
      bid.refunded = round6(bid.deposit - bid.paid);
      bid.status = filled === 0 ? "lost" : filled < bid.revealed!.quantity ? "partial" : "won";
      this.credit(bid.bidder, bid.refunded);
      if (filled > 0) this.addClaims(bid.bidder, b.id, filled, result.clearingPrice!);
    }
    if (!result.clearingPrice || result.sold === 0) {
      b.status = "unsold";
      this.relock(p);
      this.log({ kind: "clear", blockId: b.id, text: `${b.mint} did not clear: no bids at or above the reserve` });
      return;
    }
    const sale = saleBreakdown(result.sold, result.clearingPrice, b.bondShare);
    b.status = "delivering";
    b.clearingPrice = result.clearingPrice;
    b.sold = result.sold;
    b.ledger.proceeds = sale.proceeds;
    b.ledger.advancePaid = sale.advance;
    b.ledger.escrowHeld = sale.escrow;
    b.ledger.bondLocked = Math.min(sale.bond, round6(p.bond - p.bondLocked + valueOf(b.quantity, (b.spotPrice ?? 0)) * b.bondShare));
    this.credit(p.owner, sale.advance);
    this.relock(p);
    this.log({
      kind: "clear",
      blockId: b.id,
      actor: p.owner,
      amount: sale.proceeds,
      text: `${b.mint} cleared at $${result.clearingPrice.toFixed(3)} per 1M: ${Math.round(result.sold / MILLION)}M sold, $${sale.advance.toFixed(2)} advanced to ${p.name}`,
    });
  }

  /** Demo participants: redeem, resell and occasionally fill asks. */
  private simulate(): boolean {
    const now = this.now();
    const live = this.state.blocks.filter((b) => this.redeemable(b, now) && b.delivered < b.sold);
    if (live.length === 0) return false;
    const b = live[Math.floor(this.rnd() * live.length)];
    const holders = this.state.holdings.filter((h) => h.blockId === b.id && this.isBot(h.owner) && h.amount > 0);
    if (holders.length === 0) return false;
    const h = holders[Math.floor(this.rnd() * holders.length)];
    const roll = this.rnd();
    const p = this.provider(b.providerId);
    if (roll < 0.7) {
      const tokens = Math.min(h.amount, Math.round(b.sold * (0.0008 + this.rnd() * 0.0025)));
      if (tokens <= 0) return false;
      h.amount -= tokens;
      this.applyDelivery(b, tokens);
      const reqs = Math.max(1, Math.round(tokens / 1800));
      this.state.requests[b.model] = (this.state.requests[b.model] ?? 0) + reqs;
      const latency = Math.round(p.record.latencyP50Ms * (0.85 + this.rnd() * 0.3));
      p.record.latencyP50Ms = Math.round(p.record.latencyP50Ms * 0.95 + latency * 0.05);
      if (this.rnd() < 0.3) {
        p.record.spotChecksRun += 1;
        if (this.rnd() < 0.995) p.record.spotChecksPassed += 1;
      }
      this.log({ kind: "redeem", blockId: b.id, actor: h.owner, text: `${(tokens / 1000).toFixed(0)}K tokens redeemed on ${b.mint} via ${p.name} (${reqs.toLocaleString("en-US")} requests)` });
      return true;
    }
    if (roll < 0.85) {
      const qty = Math.round((h.amount * (0.05 + this.rnd() * 0.1)) / MILLION) * MILLION;
      if (qty <= 0) return false;
      h.amount -= qty;
      h.listed += qty;
      const price = round6(b.clearingPrice! * (1 + this.rnd() * 0.1));
      this.state.asks.push({ id: this.nextId("ask"), blockId: b.id, seller: h.owner, quantity: qty, price, createdAt: now });
      this.log({ kind: "ask", blockId: b.id, actor: h.owner, text: `${qty / MILLION}M ${b.mint} offered at $${price.toFixed(3)}` });
      return true;
    }
    const asks = this.state.asks.filter((a) => this.isBot(a.seller) && a.blockId === b.id);
    if (asks.length === 0) return false;
    const ask = asks[Math.floor(this.rnd() * asks.length)];
    const buyer = this.state.bots[Math.floor(this.rnd() * 14)];
    this.executeFill(ask, ask.quantity, buyer);
    return true;
  }

  private executeFill(ask: Ask, quantity: number, buyer: Address): Fill {
    const b = this.block(ask.blockId);
    const r = resaleProceeds(quantity, ask.price);
    if (!this.isBot(buyer)) this.debit(buyer, r.gross);
    this.credit(ask.seller, r.net);
    this.state.feesCollected = round6(this.state.feesCollected + r.fee);
    const seller = this.holding(ask.seller, ask.blockId, true)!;
    seller.listed -= quantity;
    this.addClaims(buyer, ask.blockId, quantity, ask.price);
    ask.quantity -= quantity;
    if (ask.quantity <= 0) this.state.asks = this.state.asks.filter((a) => a.id !== ask.id);
    const fill: Fill = {
      id: this.nextId("fil"),
      blockId: ask.blockId,
      askId: ask.id,
      seller: ask.seller,
      buyer,
      quantity,
      price: ask.price,
      fee: r.fee,
      at: this.now(),
    };
    this.state.fills.push(fill);
    this.log({ kind: "fill", blockId: b.id, actor: buyer, amount: r.gross, text: `${(quantity / MILLION).toLocaleString("en-US")}M ${b.mint} resold at $${ask.price.toFixed(3)}` });
    return fill;
  }

  // ---------------------------------------------------------------- reads

  async getMarketStats(): Promise<MarketStats> {
    const s = this.state;
    const cleared = s.blocks.filter((b) => b.clearingPrice != null);
    const discounts = cleared.map((b) => discount(b.clearingPrice!, (b.spotPrice ?? 0)));
    return {
      openAuctions: s.blocks.filter((b) => b.status === "commit" || b.status === "reveal").length,
      liveBlocks: s.blocks.filter((b) => b.status === "delivering").length,
      primaryVolume: round6(cleared.reduce((a, b) => a + b.ledger.proceeds, 0)),
      resaleVolume: round6(s.fills.reduce((a, f) => a + valueOf(f.quantity, f.price), 0)),
      tokensSold: cleared.reduce((a, b) => a + b.sold, 0),
      tokensDelivered: cleared.reduce((a, b) => a + b.delivered, 0),
      escrowHeld: round6(
        s.blocks.filter((b) => b.status === "delivering").reduce((a, b) => a + b.ledger.escrowHeld - b.ledger.escrowReleased, 0),
      ),
      bondsPosted: round6(s.providers.reduce((a, p) => a + p.bond, 0)),
      feesCollected: s.feesCollected,
      avgDiscount: discounts.length ? discounts.reduce((a, b) => a + b, 0) / discounts.length : 0,
    };
  }

  private withRecord(p: Provider): Provider {
    const settled = this.state.blocks.filter((b) => b.providerId === p.id && b.status === "settled");
    const owed = settled.reduce((a, b) => a + b.sold, 0);
    const delivered = settled.reduce((a, b) => a + b.delivered, 0);
    const out = clone(p);
    out.record.deliveredShare = owed > 0 ? delivered / owed : 1;
    return out;
  }

  async listProviders(): Promise<Provider[]> {
    return this.state.providers.map((p) => this.withRecord(p));
  }

  async getProvider(id: string): Promise<Provider | null> {
    const p = this.state.providers.find((x) => x.id === id);
    return p ? this.withRecord(p) : null;
  }

  async getProviderByOwner(owner: Address): Promise<Provider | null> {
    const p = this.state.providers.find((x) => x.owner === owner);
    return p ? this.withRecord(p) : null;
  }

  async listBlocks(filter?: { status?: BlockStatus[]; providerId?: string }): Promise<Block[]> {
    return clone(
      this.state.blocks.filter(
        (b) =>
          (!filter?.status || filter.status.includes(b.status)) &&
          (!filter?.providerId || b.providerId === filter.providerId),
      ),
    );
  }

  async getBlock(id: string): Promise<Block | null> {
    const b = this.state.blocks.find((x) => x.id === id);
    return b ? clone(b) : null;
  }

  async getCurve(): Promise<CurvePoint[]> {
    const points = new Map<string, CurvePoint & { wsum: number; spotSum: number; spotN: number; lastFill: number }>();
    for (const b of this.state.blocks) {
      const key = `${b.model}|${b.deliveryMonth}`;
      let pt = points.get(key);
      if (!pt) {
        pt = { model: b.model, deliveryMonth: b.deliveryMonth, clearing: null, resale: null, spot: null, volume: 0, wsum: 0, spotSum: 0, spotN: 0, lastFill: 0 };
        points.set(key, pt);
      }
      pt.spotSum += (b.spotPrice ?? 0);
      pt.spotN += 1;
      if (b.clearingPrice != null && b.sold > 0) {
        pt.wsum += b.clearingPrice * b.sold;
        pt.volume += b.sold;
      }
    }
    for (const f of this.state.fills) {
      const b = this.block(f.blockId);
      const pt = points.get(`${b.model}|${b.deliveryMonth}`)!;
      if (f.at > pt.lastFill) {
        pt.lastFill = f.at;
        pt.resale = f.price;
      }
    }
    return [...points.values()]
      .map(({ wsum, spotSum, spotN, lastFill: _l, ...pt }) => ({
        ...pt,
        clearing: pt.volume > 0 ? round6(wsum / pt.volume) : null,
        spot: spotN > 0 ? round6(spotSum / spotN) : null,
      }))
      .sort((a, b) => a.model.localeCompare(b.model) || a.deliveryMonth.localeCompare(b.deliveryMonth));
  }

  async listAsks(blockId?: string): Promise<Ask[]> {
    return clone(this.state.asks.filter((a) => !blockId || a.blockId === blockId)).sort((a, b) => a.price - b.price);
  }

  async listFills(blockId?: string): Promise<Fill[]> {
    return clone(this.state.fills.filter((f) => !blockId || f.blockId === blockId)).sort((a, b) => b.at - a.at);
  }

  async getUsdcBalance(owner: Address): Promise<number> {
    return this.balance(owner);
  }

  async listHoldings(owner: Address): Promise<Holding[]> {
    return clone(this.state.holdings.filter((h) => h.owner === owner && h.amount + h.inChannels + h.listed > 0));
  }

  async listBids(filter: { owner?: Address; blockId?: string }): Promise<Bid[]> {
    return clone(
      this.state.bids.filter((b) => (!filter.owner || b.bidder === filter.owner) && (!filter.blockId || b.blockId === filter.blockId)),
    )
      .map((b) => (filter.owner ? b : this.mask(b)))
      .sort((a, b) => b.committedAt - a.committedAt);
  }

  /** Others' sealed values stay hidden until the reveal phase. */
  private mask(b: Bid): Bid {
    const block = this.block(b.blockId);
    if (block.status === "commit") return { ...b, revealed: undefined };
    return b;
  }

  async listChannels(owner: Address): Promise<Channel[]> {
    return clone(this.state.channels.filter((c) => c.owner === owner)).sort((a, b) => b.openedAt - a.openedAt);
  }

  async listReceipts(filter: { owner?: Address; providerId?: string; limit?: number }): Promise<Receipt[]> {
    return clone(
      this.state.receipts
        .filter((r) => (!filter.owner || r.owner === filter.owner) && (!filter.providerId || r.providerId === filter.providerId))
        .slice(0, filter.limit ?? 100),
    );
  }

  async listModelUsage(): Promise<ModelUsage[]> {
    return MODELS.map((m) => {
      const blocks = this.state.blocks.filter((b) => b.model === m.name);
      return {
        model: m.name,
        developer: m.developer,
        tokensRedeemed: blocks.reduce((a, b) => a + b.delivered, 0),
        tokensSold: blocks.reduce((a, b) => a + b.sold, 0),
        requests: this.state.requests[m.name] ?? 0,
        providers: new Set(blocks.map((b) => b.providerId)).size,
      };
    }).sort((a, b) => b.tokensRedeemed - a.tokensRedeemed);
  }

  async listActivity(limit = 30): Promise<Activity[]> {
    return clone(this.state.activity.slice(0, limit));
  }

  // ---------------------------------------------------------------- provider writes

  registerProvider(signer: CuspSigner, input: RegisterProviderInput) {
    return this.tx(() => {
      if (this.state.providers.some((p) => p.owner === signer.publicKey)) throw new CuspError("This wallet already runs a provider");
      if (!input.name.trim()) throw new CuspError("Name the provider");
      if (!/^https?:\/\//.test(input.endpoint)) throw new CuspError("The endpoint must be an http(s) URL");
      if (input.models.length === 0) throw new CuspError("Pick at least one model");
      if (!(input.bond > 0)) throw new CuspError("Post a bond above zero");
      this.debit(signer.publicKey, input.bond);
      const now = this.now();
      const p: Provider = {
        id: this.nextId("prv"),
        owner: signer.publicKey,
        name: input.name.trim(),
        endpoint: input.endpoint.trim(),
        models: input.models,
        bond: round6(input.bond),
        bondLocked: 0,
        attestation: input.attestation,
        status: "active",
        registeredAt: now,
        record: {
          deliveredShare: 1,
          uptime: 1,
          latencyP50Ms: 450,
          latencyP95Ms: 1100,
          spotChecksRun: 0,
          spotChecksPassed: 0,
          loggingSince: now,
          slashEvents: [],
        },
      };
      this.state.providers.push(p);
      this.log({ kind: "register", actor: p.owner, amount: p.bond, text: `${p.name} registered with a $${p.bond.toFixed(2)} bond` });
      return this.withRecord(p);
    });
  }

  addBond(signer: CuspSigner, providerId: string, amount: number) {
    return this.tx(() => {
      const p = this.provider(providerId);
      if (p.owner !== signer.publicKey) throw new CuspError("Only the provider's owner can add bond");
      if (!(amount > 0)) throw new CuspError("Enter an amount above zero");
      this.debit(signer.publicKey, amount);
      p.bond = round6(p.bond + amount);
      return this.withRecord(p);
    });
  }

  listBlock(signer: CuspSigner, input: ListBlockInput) {
    return this.tx(() => {
      const p = this.provider(input.providerId);
      if (p.owner !== signer.publicKey) throw new CuspError("Only the provider's owner can list blocks");
      if (!p.models.includes(input.model)) throw new CuspError("The provider has not registered that model");
      if (!(input.quantity > 0)) throw new CuspError("Enter a quantity");
      if (!(input.reservePrice > 0)) throw new CuspError("Enter a reserve price");
      const need = valueOf(input.quantity, (input.spotPrice ?? 0)) * input.bondShare;
      if (p.bond - p.bondLocked + 1e-9 < need) {
        throw new CuspError(`Bond too small: this block locks up to $${need.toFixed(2)}, $${(p.bond - p.bondLocked).toFixed(2)} is free`);
      }
      const now = this.now();
      const n = this.state.blocks.filter((b) => b.model === input.model && b.deliveryMonth === input.deliveryMonth).length + 1;
      const b: Block = {
        id: this.nextId("blk"),
        providerId: p.id,
        mint: mintSymbol(input.model, input.deliveryMonth, n),
        model: input.model,
        quantity: Math.round(input.quantity),
        deliveryMonth: input.deliveryMonth,
        minTpm: input.minTpm,
        reservePrice: round6(input.reservePrice),
        spotPrice: round6(input.spotPrice),
        bondShare: input.bondShare,
        status: "commit",
        createdAt: now,
        commitEndsAt: now + COMMIT_MS,
        revealEndsAt: now + COMMIT_MS + REVEAL_MS,
        windowStartsAt: monthStart(input.deliveryMonth),
        windowEndsAt: monthEnd(input.deliveryMonth),
        clearingPrice: null,
        sold: 0,
        delivered: 0,
        bidCount: 0,
        ledger: emptyLedger(),
      };
      this.state.blocks.push(b);
      this.relock(p);
      this.seedBotBids(b);
      this.log({ kind: "list", blockId: b.id, actor: p.owner, text: `${p.name} listed ${(b.quantity / MILLION).toLocaleString("en-US")}M ${b.model} tokens (${b.mint})` });
      return clone(b);
    });
  }

  /** Demo bidders join new auctions so a fresh listing has a market. */
  private seedBotBids(b: Block) {
    const n = 2 + Math.floor(this.rnd() * 3);
    for (let i = 0; i < n; i++) {
      const price = round6((b.spotPrice ?? 0) * (0.66 + this.rnd() * 0.22));
      if (price < b.reservePrice) continue;
      const quantity = Math.round((b.quantity * (0.1 + this.rnd() * 0.25)) / MILLION) * MILLION;
      if (quantity <= 0) continue;
      const bid: Bid = {
        id: this.nextId("bid"),
        blockId: b.id,
        bidder: this.state.bots[Math.floor(this.rnd() * 14)],
        commitment: randomSignature().slice(0, 44),
        deposit: Math.ceil(valueOf(quantity, price) * (1.1 + this.rnd() * 0.4)),
        committedAt: this.now() + Math.round(this.rnd() * 30_000),
        status: "committed",
        filled: 0,
        paid: 0,
        refunded: 0,
      };
      this.state.bids.push(bid);
      this.state.botReveals[bid.id] = { price, quantity };
      b.bidCount++;
    }
  }

  // ---------------------------------------------------------------- auction writes

  commitBid(signer: CuspSigner, input: CommitBidInput) {
    return this.tx(() => {
      const b = this.block(input.blockId);
      if (b.status !== "commit" || this.now() >= b.commitEndsAt) throw new CuspError("The commit phase has closed");
      if (!/^[0-9a-f]{64}$/.test(input.commitment)) throw new CuspError("Malformed commitment");
      if (!(input.deposit > 0)) throw new CuspError("The deposit must be above zero");
      if (this.state.bids.some((x) => x.commitment === input.commitment)) throw new CuspError("Commitment already used");
      if (input.signature && !verify(input.signature, new TextEncoder().encode(input.commitment), signer.publicKey)) {
        throw new CuspError("The wallet signature does not match the commitment");
      }
      this.debit(signer.publicKey, input.deposit);
      const bid: Bid = {
        id: this.nextId("bid"),
        blockId: b.id,
        bidder: signer.publicKey,
        commitment: input.commitment,
        deposit: round6(input.deposit),
        committedAt: this.now(),
        signature: input.signature,
        status: "committed",
        filled: 0,
        paid: 0,
        refunded: 0,
      };
      this.state.bids.push(bid);
      b.bidCount++;
      this.log({ kind: "commit", blockId: b.id, actor: signer.publicKey, text: `Sealed bid committed on ${b.mint} with a $${bid.deposit.toFixed(2)} deposit` });
      return bid;
    });
  }

  revealBid(signer: CuspSigner, input: RevealBidInput) {
    return this.tx(() => {
      const bid = this.state.bids.find((x) => x.id === input.bidId);
      if (!bid) throw new CuspError("Bid not found");
      if (bid.bidder !== signer.publicKey) throw new CuspError("Only the bidder can reveal");
      const b = this.block(bid.blockId);
      if (b.status !== "reveal") throw new CuspError(b.status === "commit" ? "Reveal opens when the commit phase ends" : "The reveal phase has closed");
      if (bid.status !== "committed") throw new CuspError("Already revealed");
      const expected = bidCommitment(b.id, signer.publicKey, input.price, input.quantity, input.salt);
      if (expected !== bid.commitment) throw new CuspError("Price, quantity or salt do not match the commitment");
      if (valueOf(input.quantity, input.price) > bid.deposit + 1e-9) throw new CuspError("The deposit does not cover price × quantity");
      bid.revealed = { price: input.price, quantity: input.quantity };
      bid.status = "revealed";
      this.log({ kind: "reveal", blockId: b.id, actor: signer.publicKey, text: `Bid revealed on ${b.mint}` });
      return bid;
    });
  }

  crankAuction(blockId: string) {
    return this.tx(() => {
      const b = this.block(blockId);
      const now = this.now();
      if (b.status === "commit" && now >= b.commitEndsAt) this.toReveal(b);
      else if (b.status === "reveal" && now >= b.revealEndsAt) this.clear(b);
      else throw new CuspError("Nothing to crank yet");
      return clone(b);
    });
  }

  /** Dev: end the current auction phase now. */
  skipPhase(blockId: string) {
    return this.tx(() => {
      const b = this.block(blockId);
      const now = this.now();
      if (b.status === "commit") {
        const shift = b.commitEndsAt - now;
        b.commitEndsAt = now;
        b.revealEndsAt -= Math.max(0, shift);
        b.revealEndsAt = Math.max(b.revealEndsAt, now + 60_000);
        this.toReveal(b);
      } else if (b.status === "reveal") {
        b.revealEndsAt = now;
        this.clear(b);
      } else if (b.status === "delivering") {
        if (now < b.windowStartsAt) b.windowStartsAt = now;
        else b.windowEndsAt = now;
      }
      return clone(b);
    });
  }

  // ---------------------------------------------------------------- resale

  placeAsk(signer: CuspSigner, input: { blockId: string; quantity: number; price: number }) {
    return this.tx(() => {
      const b = this.block(input.blockId);
      if (b.status !== "delivering" || this.now() > b.windowEndsAt) throw new CuspError("Claims trade only until the delivery window closes");
      const h = this.holding(signer.publicKey, b.id);
      if (!h || h.amount < input.quantity) throw new CuspError("You do not hold that many free claims");
      if (!(input.quantity > 0) || !(input.price > 0)) throw new CuspError("Enter a quantity and a price");
      h.amount -= input.quantity;
      h.listed += input.quantity;
      const ask: Ask = { id: this.nextId("ask"), blockId: b.id, seller: signer.publicKey, quantity: Math.round(input.quantity), price: round6(input.price), createdAt: this.now() };
      this.state.asks.push(ask);
      this.log({ kind: "ask", blockId: b.id, actor: signer.publicKey, text: `${(ask.quantity / MILLION).toLocaleString("en-US")}M ${b.mint} offered at $${ask.price.toFixed(3)}` });
      return ask;
    });
  }

  cancelAsk(signer: CuspSigner, askId: string) {
    return this.tx(() => {
      const ask = this.state.asks.find((a) => a.id === askId);
      if (!ask) throw new CuspError("Offer not found");
      if (ask.seller !== signer.publicKey) throw new CuspError("Only the seller can cancel");
      const h = this.holding(ask.seller, ask.blockId, true)!;
      h.listed -= ask.quantity;
      h.amount += ask.quantity;
      this.state.asks = this.state.asks.filter((a) => a.id !== askId);
      return null;
    });
  }

  fillAsk(signer: CuspSigner, input: { askId: string; quantity: number }) {
    return this.tx(() => {
      const ask = this.state.asks.find((a) => a.id === input.askId);
      if (!ask) throw new CuspError("Offer no longer available");
      if (ask.seller === signer.publicKey) throw new CuspError("That is your own offer");
      const b = this.block(ask.blockId);
      if (b.status !== "delivering" || this.now() > b.windowEndsAt) throw new CuspError("The delivery window has closed");
      const qty = Math.min(Math.round(input.quantity), ask.quantity);
      if (!(qty > 0)) throw new CuspError("Enter a quantity");
      return this.executeFill(ask, qty, signer.publicKey);
    });
  }

  // ---------------------------------------------------------------- channels

  openChannel(signer: CuspSigner, input: { blockId: string; quantity: number; sessionKey: Address; authSignature?: string }) {
    return this.tx(() => {
      const b = this.block(input.blockId);
      if (!this.redeemable(b)) {
        throw new CuspError(this.now() < b.windowStartsAt ? "The delivery window has not opened yet" : "This block is not redeemable");
      }
      const h = this.holding(signer.publicKey, b.id);
      if (!h || h.amount < input.quantity) throw new CuspError("You do not hold that many free claims");
      if (!(input.quantity > 0)) throw new CuspError("Enter a quantity");
      if (input.authSignature && !verify(input.authSignature, channelAuthMessage(b.id, input.quantity, input.sessionKey), signer.publicKey)) {
        throw new CuspError("The wallet signature does not authorise this session key");
      }
      h.amount -= input.quantity;
      h.inChannels += input.quantity;
      const c: Channel = {
        id: this.nextId("chn"),
        owner: signer.publicKey,
        blockId: b.id,
        deposit: Math.round(input.quantity),
        spent: 0,
        nonce: 0,
        sessionKey: input.sessionKey,
        openedAt: this.now(),
        status: "open",
      };
      this.state.channels.push(c);
      this.log({ kind: "channel-open", blockId: b.id, actor: signer.publicKey, text: `Payment channel opened with ${(c.deposit / MILLION).toLocaleString("en-US")}M ${b.mint}` });
      return c;
    });
  }

  private closeChannelNow(c: Channel) {
    const h = this.holding(c.owner, c.blockId, true)!;
    const unused = c.deposit - c.spent;
    h.inChannels -= unused;
    h.amount += unused;
    c.status = "closed";
    c.closedAt = this.now();
    return unused;
  }

  closeChannel(signer: CuspSigner, channelId: string) {
    return this.tx(() => {
      const c = this.state.channels.find((x) => x.id === channelId);
      if (!c) throw new CuspError("Channel not found");
      if (c.owner !== signer.publicKey) throw new CuspError("Only the channel owner can close it");
      if (c.status !== "open") throw new CuspError("Channel already closed");
      const unused = this.closeChannelNow(c);
      const b = this.block(c.blockId);
      this.log({ kind: "channel-close", blockId: b.id, actor: c.owner, text: `Channel closed: ${(c.spent / 1000).toFixed(1)}K tokens spent, ${(unused / MILLION).toFixed(3)}M claims returned` });
      return c;
    });
  }

  submitReceipt(receipt: Receipt) {
    return this.tx(() => {
      const c = this.state.channels.find((x) => x.id === receipt.channelId);
      if (!c || c.status !== "open") throw new CuspError("Channel is not open");
      if (receipt.nonce <= c.nonce) throw new CuspError("Stale voucher");
      if (!verify(receipt.voucherSignature, voucherMessage(c.id, receipt.nonce, receipt.cumulative), c.sessionKey)) {
        throw new CuspError("Voucher signature does not match the channel's session key");
      }
      if (
        !verify(
          receipt.gatewaySignature,
          receiptMessage({ ...receipt, modelDigest: receipt.verification.modelDigest, spotChecked: receipt.verification.spotChecked, spotCheckPassed: receipt.verification.spotCheckPassed, attested: receipt.verification.attested }),
          receipt.gatewayKey,
        )
      ) {
        throw new CuspError("Gateway signature does not verify");
      }
      const b = this.block(c.blockId);
      const tokens = Math.min(receipt.totalTokens, c.deposit - c.spent, receipt.cumulative - c.spent);
      if (tokens <= 0) throw new CuspError("The channel has no claims left");
      c.spent += tokens;
      c.nonce = receipt.nonce;
      const h = this.holding(c.owner, c.blockId, true)!;
      h.inChannels -= tokens;
      const released = this.applyDelivery(b, tokens);
      const p = this.provider(b.providerId);
      const latency = receipt.latencyMs;
      p.record.latencyP50Ms = Math.round(p.record.latencyP50Ms * 0.9 + latency * 0.1);
      if (receipt.verification.spotChecked) {
        p.record.spotChecksRun += 1;
        if (receipt.verification.spotCheckPassed) p.record.spotChecksPassed += 1;
      }
      this.state.requests[b.model] = (this.state.requests[b.model] ?? 0) + 1;
      const stored: Receipt = { ...receipt, totalTokens: tokens, released, providerId: b.providerId, blockId: b.id, owner: c.owner };
      this.state.receipts.unshift(stored);
      if (this.state.receipts.length > 300) this.state.receipts.length = 300;
      this.log({ kind: "redeem", blockId: b.id, actor: c.owner, amount: released, text: `${tokens.toLocaleString("en-US")} tokens redeemed on ${b.mint} through the gateway` });
      return stored;
    });
  }

  // ---------------------------------------------------------------- settlement

  settleBlock(blockId: string) {
    return this.tx(() => {
      const b = this.block(blockId);
      if (b.status !== "delivering") throw new CuspError("Only live blocks settle");
      if (this.now() <= b.windowEndsAt) throw new CuspError("The delivery window is still open");
      const p = this.provider(b.providerId);
      for (const c of this.state.channels.filter((x) => x.blockId === b.id && x.status === "open")) this.closeChannelNow(c);
      for (const a of this.state.asks.filter((x) => x.blockId === b.id)) {
        const h = this.holding(a.seller, b.id, true)!;
        h.listed -= a.quantity;
        h.amount += a.quantity;
      }
      this.state.asks = this.state.asks.filter((x) => x.blockId !== b.id);
      const undelivered = b.sold - b.delivered;
      const d = deliveryState(b.sold, b.clearingPrice!, b.delivered);
      const s = slash(undelivered, b.clearingPrice!, d.escrowRemaining, b.ledger.bondLocked);
      // Pay holders of outstanding claims pro rata and burn the claims.
      const holders = this.state.holdings.filter((h) => h.blockId === b.id && h.amount > 0);
      const outstanding = holders.reduce((a, h) => a + h.amount, 0);
      for (const h of holders) {
        const share = outstanding > 0 ? h.amount / outstanding : 0;
        this.credit(h.owner, round6(s.total * share));
        h.amount = 0;
      }
      const feeDue = round6(d.feeAccrued - b.ledger.feesPaid);
      const feeFromBond = Math.min(feeDue, s.bondReturned);
      this.state.feesCollected = round6(this.state.feesCollected + feeFromBond);
      b.ledger.feesPaid = round6(b.ledger.feesPaid + feeFromBond);
      b.ledger.refunded = round6(s.refundFromEscrow + s.refundFromBond);
      b.ledger.penaltyPaid = s.penalty;
      p.bond = round6(p.bond - s.refundFromBond - s.penalty - feeFromBond);
      b.ledger.bondLocked = 0;
      b.status = "settled";
      this.relock(p);
      if (undelivered > 0) {
        p.record.slashEvents.push({ blockId: b.id, at: this.now(), undeliveredTokens: undelivered, refund: s.refund, penalty: s.penalty });
        this.log({
          kind: "slash",
          blockId: b.id,
          actor: p.owner,
          amount: s.total,
          text: `${b.mint} settled short: ${(undelivered / MILLION).toFixed(2)}M undelivered, $${s.refund.toFixed(2)} refunded and $${s.penalty.toFixed(2)} paid from ${p.name}'s bond`,
        });
      } else {
        this.log({ kind: "settle", blockId: b.id, actor: p.owner, text: `${b.mint} settled in full` });
      }
      return clone(b);
    });
  }

  // ---------------------------------------------------------------- faucet

  requestUsdc(owner: Address, amount: number) {
    return this.tx(() => {
      this.credit(owner, amount);
      this.log({ kind: "faucet", actor: owner, amount, text: `${amount.toLocaleString("en-US")} USDC from the local faucet sent to a wallet` });
      return this.balance(owner);
    });
  }

  /**
   * Local mode's welcome grant: demo USDC for a wallet this market has never
   * seen. Scoped to the local state, so a demo reset grants again.
   */
  async welcome(owner: Address): Promise<number | null> {
    this.adoptNewer();
    if (this.state.balances[owner] !== undefined || this.state.activity.some((a) => a.actor === owner)) return null;
    const r = await this.requestUsdc(owner, FAUCET_AMOUNT);
    return r.value;
  }

  /** Months a provider can list for: this month and the next five. */
  listableMonths(): string[] {
    const cur = ymOf(this.now());
    return Array.from({ length: 6 }, (_, i) => addMonths(cur, i));
  }

  spotFor(model: string): number {
    return modelInfo(model).spot;
  }
}
