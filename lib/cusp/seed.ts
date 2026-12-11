/**
 * Demo market for local mode. Everything here is generated: provider names,
 * addresses, volumes and prices are illustrative, not real market data.
 * The generator is seeded, so every fresh local session starts the same.
 */
import { base58Encode } from "./crypto";
import { MILLION, deliveryState, round6, saleBreakdown, slash, valueOf } from "./math";
import { MODELS, modelInfo } from "./models";
import type { Activity, Ask, Bid, Block, Fill, Holding, Provider } from "./types";

export type LocalState = {
  version: number;
  /** Save counter; the highest revision wins across tabs. */
  rev: number;
  seq: number;
  providers: Provider[];
  blocks: Block[];
  bids: Bid[];
  /** Sealed values of demo bidders' bids, revealed when the reveal phase opens. */
  botReveals: Record<string, { price: number; quantity: number }>;
  holdings: Holding[];
  asks: Ask[];
  fills: Fill[];
  channels: import("./types").Channel[];
  receipts: import("./types").Receipt[];
  balances: Record<string, number>;
  activity: Activity[];
  /** Requests served per model (demo counter plus real receipts). */
  requests: Record<string, number>;
  feesCollected: number;
  /** Addresses of demo participants (bots). */
  bots: string[];
  /** Local clock offset, ms (dev fast-forward). */
  clockOffset: number;
};

export const STATE_VERSION = 5;

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function ymOf(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function addMonths(ym: string, n: number): string {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return ymOf(d.getTime());
}

export function monthStart(ym: string): number {
  const [y, m] = ym.split("-").map(Number);
  return Date.UTC(y, m - 1, 1);
}

export function monthEnd(ym: string): number {
  return monthStart(addMonths(ym, 1)) - 1;
}

export const MONTH_CODES = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

export function mintSymbol(model: string, ym: string, n: number): string {
  const [y, m] = ym.split("-").map(Number);
  return `c${modelInfo(model).code}-${MONTH_CODES[m - 1]}${String(y).slice(2)}-${n}`;
}

export const emptyLedger = () => ({
  proceeds: 0,
  advancePaid: 0,
  escrowHeld: 0,
  escrowReleased: 0,
  feesPaid: 0,
  bondLocked: 0,
  refunded: 0,
  penaltyPaid: 0,
});

type ProviderSeed = {
  name: string;
  slug: string;
  models: string[];
  attestation: boolean;
  uptime: number;
  p50: number;
  p95: number;
  checks: number;
  passed: number;
  days: number;
  reliability: number;
};

const DSF = "DeepSeek V4.1 Flash 1017";
const GLM = "GLM-5.3";
const KIM = "Kimi K3.1 Pro";
const MMX = "MiniMax M3.1 Flash";
const NEM = "Nemotron 3 Ultra";
const L70 = "Llama 3.3 70B";

/** Fictional demo providers. `attestation` is what each one declares; nothing in the demo checks it. */
const PROVIDERS: ProviderSeed[] = [
  { name: "Lattice Compute", slug: "lattice", models: [GLM, L70], attestation: true, uptime: 0.998, p50: 410, p95: 980, checks: 212, passed: 212, days: 150, reliability: 0.995 },
  { name: "Northbeam GPU", slug: "northbeam", models: [MMX, DSF, NEM], attestation: false, uptime: 0.994, p50: 520, p95: 1300, checks: 180, passed: 179, days: 128, reliability: 0.985 },
  { name: "Ember Nodes", slug: "ember", models: [DSF, KIM], attestation: true, uptime: 0.991, p50: 640, p95: 1550, checks: 140, passed: 139, days: 112, reliability: 0.98 },
  { name: "Halcyon Inference", slug: "halcyon", models: [NEM, GLM], attestation: false, uptime: 0.989, p50: 380, p95: 890, checks: 96, passed: 96, days: 84, reliability: 0.99 },
  { name: "Tessera Labs", slug: "tessera", models: [L70, KIM], attestation: true, uptime: 0.996, p50: 450, p95: 1100, checks: 160, passed: 158, days: 140, reliability: 0.99 },
  { name: "Kite Hosting", slug: "kite", models: [MMX, NEM, DSF], attestation: false, uptime: 0.962, p50: 760, p95: 2100, checks: 88, passed: 84, days: 70, reliability: 0.9 },
];

const QUANTITIES = [250, 500, 750, 1000, 1500, 2000];

export function createSeed(now: number): LocalState {
  const rnd = mulberry32(20261211);
  const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
  const between = (a: number, b: number) => a + (b - a) * rnd();
  const addr = () => base58Encode(Uint8Array.from({ length: 32 }, () => Math.floor(rnd() * 256)));
  let seq = 1;
  const id = (p: string) => `${p}_${(seq++).toString(36).padStart(4, "0")}`;

  const cur = ymOf(now);
  const DAY = 86_400_000;
  const state: LocalState = {
    version: STATE_VERSION,
    rev: 0,
    seq: 0,
    providers: [],
    blocks: [],
    bids: [],
    botReveals: {},
    holdings: [],
    asks: [],
    fills: [],
    channels: [],
    receipts: [],
    balances: {},
    activity: [],
    requests: {},
    feesCollected: 0,
    bots: [],
    clockOffset: 0,
  };
  const bots = Array.from({ length: 14 }, addr);
  state.bots = bots;
  const activity = (a: Omit<Activity, "id">) => state.activity.push({ id: id("act"), ...a });

  // Providers
  const providers = PROVIDERS.map((p): Provider => ({
    id: id("prv"),
    owner: addr(),
    name: p.name,
    endpoint: `https://${p.slug}.inference.example/v1`,
    models: p.models,
    bond: 0,
    bondLocked: 0,
    attestation: p.attestation,
    status: "active",
    registeredAt: now - p.days * DAY,
    record: {
      deliveredShare: 1,
      uptime: p.uptime,
      latencyP50Ms: p.p50,
      latencyP95Ms: p.p95,
      spotChecksRun: p.checks,
      spotChecksPassed: p.passed,
      loggingSince: now - (p.days + 30) * DAY,
      slashEvents: [],
    },
  }));
  state.providers = providers;
  providers.forEach((p) => bots.push(p.owner));

  const spotAt = (model: string, monthsFromNow: number) =>
    round6(modelInfo(model).spot * (1 - 0.023 * monthsFromNow));

  const holdersFor = (block: Block, outstanding: number, costBasis: number) => {
    const owners = [pick(bots.slice(0, 14)), pick(bots.slice(0, 14)), pick(bots.slice(0, 14))].filter(
      (v, i, a) => a.indexOf(v) === i,
    );
    let left = outstanding;
    owners.forEach((owner, i) => {
      const amt = i === owners.length - 1 ? left : Math.round((outstanding / owners.length) * between(0.7, 1.2));
      const take = Math.min(left, Math.max(0, amt));
      left -= take;
      if (take > 0)
        state.holdings.push({ blockId: block.id, owner, amount: take, inChannels: 0, listed: 0, costBasis });
    });
  };

  const makeBlock = (
    p: Provider,
    model: string,
    ym: string,
    quantityM: number,
    status: Block["status"],
    opts: { commitEndsAt: number; revealEndsAt: number; monthsFromNow: number },
  ): Block => {
    const spot = spotAt(model, opts.monthsFromNow);
    return {
      id: id("blk"),
      providerId: p.id,
      mint: mintSymbol(model, ym, state.blocks.filter((b) => b.model === model && b.deliveryMonth === ym).length + 1),
      model,
      quantity: quantityM * MILLION,
      deliveryMonth: ym,
      minTpm: pick([20_000, 40_000, 60_000, 100_000]),
      reservePrice: round6(spot * 0.62),
      spotPrice: spot,
      bondShare: 0.2,
      status,
      createdAt: opts.commitEndsAt - 3 * DAY,
      commitEndsAt: opts.commitEndsAt,
      revealEndsAt: opts.revealEndsAt,
      windowStartsAt: monthStart(ym),
      windowEndsAt: monthEnd(ym),
      clearingPrice: null,
      sold: 0,
      delivered: 0,
      bidCount: 0,
      ledger: emptyLedger(),
    };
  };

  /** Clear a block at a sampled discount and fill in its ledger. */
  const clearBlock = (b: Block, disc: number) => {
    const clearing = round6((b.spotPrice ?? 0) * (1 - disc));
    const sold = Math.round(b.quantity * between(0.85, 1) / MILLION) * MILLION;
    const sale = saleBreakdown(sold, clearing, b.bondShare);
    b.clearingPrice = clearing;
    b.sold = sold;
    b.bidCount = 3 + Math.floor(rnd() * 8);
    b.ledger.proceeds = sale.proceeds;
    b.ledger.advancePaid = sale.advance;
    b.ledger.escrowHeld = sale.escrow;
    b.ledger.bondLocked = sale.bond;
    return sale;
  };

  const deliver = (b: Block, delivered: number) => {
    b.delivered = delivered;
    const d = deliveryState(b.sold, b.clearingPrice!, delivered);
    const fee = Math.min(d.feeAccrued, d.escrowReleased);
    b.ledger.escrowReleased = d.escrowReleased;
    b.ledger.feesPaid = round6(fee);
    state.feesCollected = round6(state.feesCollected + fee);
  };

  const seedFills = (b: Block, n: number, from: number, to: number) => {
    for (let i = 0; i < n; i++) {
      const qty = Math.round(between(0.02, 0.08) * b.sold / MILLION) * MILLION;
      if (qty <= 0) continue;
      const price = round6(b.clearingPrice! * between(0.96, 1.12));
      const fee = round6(valueOf(qty, price) * 0.01);
      const at = Math.round(between(from, to));
      state.fills.push({
        id: id("fil"),
        blockId: b.id,
        askId: id("ask"),
        seller: pick(bots.slice(0, 14)),
        buyer: pick(bots.slice(0, 14)),
        quantity: qty,
        price,
        fee,
        at,
      });
      state.feesCollected = round6(state.feesCollected + fee);
    }
  };

  // Settled history, three months back.
  for (let back = 3; back >= 1; back--) {
    const ym = addMonths(cur, -back);
    providers.forEach((p, pi) => {
      const seedInfo = PROVIDERS[pi];
      const model = p.models[(back + pi) % p.models.length];
      const b = makeBlock(p, model, ym, pick(QUANTITIES), "settled", {
        commitEndsAt: monthStart(ym) - 5 * DAY,
        revealEndsAt: monthStart(ym) - 5 * DAY + 3_600_000,
        monthsFromNow: -back,
      });
      state.blocks.push(b);
      const sale = clearBlock(b, between(0.17, 0.3));
      const missed = p.name === "Kite Hosting" && back === 2;
      const share = missed ? 0.88 : Math.min(1, seedInfo.reliability + between(0, 0.03));
      const delivered = Math.round((b.sold * share) / MILLION) * MILLION;
      deliver(b, delivered);
      const d = deliveryState(b.sold, b.clearingPrice!, delivered);
      const s = slash(b.sold - delivered, b.clearingPrice!, d.escrowRemaining, sale.bond);
      b.ledger.refunded = round6(s.refundFromEscrow + s.refundFromBond);
      b.ledger.penaltyPaid = s.penalty;
      b.ledger.escrowHeld = 0;
      b.ledger.bondLocked = 0;
      if (s.refund > 0) {
        p.record.slashEvents.push({
          blockId: b.id,
          at: monthEnd(ym),
          undeliveredTokens: b.sold - delivered,
          refund: s.refund,
          penalty: s.penalty,
        });
      }
      seedFills(b, 2 + Math.floor(rnd() * 3), monthStart(ym), monthEnd(ym));
    });
  }

  // Current month: live blocks part-way through delivery.
  const monthProgress = (now - monthStart(cur)) / (monthEnd(cur) - monthStart(cur));
  providers.forEach((p, pi) => {
    const model = p.models[pi % p.models.length];
    const b = makeBlock(p, model, cur, pick(QUANTITIES), "delivering", {
      commitEndsAt: monthStart(cur) - 4 * DAY,
      revealEndsAt: monthStart(cur) - 4 * DAY + 3_600_000,
      monthsFromNow: 0,
    });
    state.blocks.push(b);
    clearBlock(b, between(0.18, 0.28));
    const progress = Math.min(0.95, Math.max(0.08, monthProgress * between(0.85, 1.1)));
    deliver(b, Math.round((b.sold * progress) / MILLION) * MILLION);
    holdersFor(b, b.sold - b.delivered, b.clearingPrice!);
    seedFills(b, 3 + Math.floor(rnd() * 3), Math.max(monthStart(cur), now - 6 * DAY), now - 60_000);
  });

  // Next month: three blocks already cleared, window not yet open.
  [0, 2, 4].forEach((pi) => {
    const p = providers[pi];
    const model = p.models[1 % p.models.length];
    const ym = addMonths(cur, 1);
    const b = makeBlock(p, model, ym, pick(QUANTITIES), "delivering", {
      commitEndsAt: now - between(2, 6) * DAY,
      revealEndsAt: now - between(1, 2) * DAY,
      monthsFromNow: 1,
    });
    state.blocks.push(b);
    clearBlock(b, between(0.2, 0.3));
    holdersFor(b, b.sold, b.clearingPrice!);
    seedFills(b, 1 + Math.floor(rnd() * 2), now - 2 * DAY, now - 120_000);
  });

  // Open auctions.
  const MIN = 60_000;
  const auctions: { pi: number; model: string; ahead: number; qty: number; commitIn: number; revealFor: number }[] = [
    { pi: 0, model: GLM, ahead: 0, qty: 500, commitIn: 4 * MIN, revealFor: 2 * MIN },
    { pi: 1, model: MMX, ahead: 0, qty: 800, commitIn: 11 * MIN, revealFor: 3 * MIN },
    { pi: 2, model: DSF, ahead: 1, qty: 1000, commitIn: 35 * MIN, revealFor: 10 * MIN },
    { pi: 3, model: NEM, ahead: 2, qty: 1500, commitIn: 3 * 60 * MIN, revealFor: 30 * MIN },
    { pi: 4, model: L70, ahead: 2, qty: 2000, commitIn: DAY, revealFor: 60 * MIN },
    { pi: 5, model: KIM, ahead: 3, qty: 1000, commitIn: 2 * DAY, revealFor: 60 * MIN },
  ];
  auctions.forEach((a) => {
    const p = providers[a.pi];
    const ym = addMonths(cur, a.ahead);
    const b = makeBlock(p, a.model, ym, a.qty, "commit", {
      commitEndsAt: now + a.commitIn,
      revealEndsAt: now + a.commitIn + a.revealFor,
      monthsFromNow: a.ahead,
    });
    b.createdAt = now - between(0.5, 6) * 3_600_000;
    state.blocks.push(b);
    const n = 3 + Math.floor(rnd() * 4);
    for (let i = 0; i < n; i++) {
      const priceBid = round6((b.spotPrice ?? 0) * between(0.66, 0.9));
      const quantity = Math.round((b.quantity * between(0.1, 0.38)) / MILLION) * MILLION;
      const bid: Bid = {
        id: id("bid"),
        blockId: b.id,
        bidder: pick(bots.slice(0, 14)),
        commitment: base58Encode(Uint8Array.from({ length: 32 }, () => Math.floor(rnd() * 256))),
        deposit: round6(Math.ceil(valueOf(quantity, priceBid) * between(1.1, 1.6))),
        committedAt: b.createdAt + Math.round(between(0, now - b.createdAt)),
        status: "committed",
        filled: 0,
        paid: 0,
        refunded: 0,
      };
      state.bids.push(bid);
      state.botReveals[bid.id] = { price: priceBid, quantity };
      b.bidCount++;
    }
    activity({ kind: "list", at: b.createdAt, blockId: b.id, actor: p.owner, text: `${p.name} listed ${a.qty.toLocaleString("en-US")}M ${a.model} tokens` });
  });

  // Bonds: each provider's posted bond covers its locked share with headroom.
  providers.forEach((p) => {
    const locked = state.blocks
      .filter((b) => b.providerId === p.id && b.status === "delivering")
      .reduce((s, b) => s + b.ledger.bondLocked, 0);
    const openLock = state.blocks
      .filter((b) => b.providerId === p.id && b.status === "commit")
      .reduce((s, b) => s + valueOf(b.quantity, (b.spotPrice ?? 0)) * b.bondShare, 0);
    p.bondLocked = round6(locked + openLock);
    p.bond = round6(Math.ceil((p.bondLocked * 1.4 + 100) / 10) * 10);
  });

  // Asks on live blocks.
  state.blocks
    .filter((b) => b.status === "delivering")
    .forEach((b) => {
      const holders = state.holdings.filter((h) => h.blockId === b.id && h.amount > 0);
      holders.slice(0, 2).forEach((h) => {
        if (rnd() < 0.35) return;
        const qty = Math.round((h.amount * between(0.08, 0.22)) / MILLION) * MILLION;
        if (qty <= 0) return;
        h.amount -= qty;
        h.listed += qty;
        state.asks.push({
          id: id("ask"),
          blockId: b.id,
          seller: h.owner,
          quantity: qty,
          price: round6(b.clearingPrice! * between(1.0, 1.12)),
          createdAt: now - Math.round(between(0.2, 30) * 3_600_000),
        });
      });
    });

  // Requests served per model, about 1,800 tokens per request.
  for (const m of MODELS) {
    const delivered = state.blocks.filter((b) => b.model === m.name).reduce((s, b) => s + b.delivered, 0);
    state.requests[m.name] = Math.round(delivered / 1800);
  }

  // Recent activity.
  state.blocks
    .filter((b) => b.status === "delivering" && b.windowStartsAt > now)
    .forEach((b) => {
      const p = providers.find((x) => x.id === b.providerId)!;
      activity({
        kind: "clear",
        at: b.revealEndsAt,
        blockId: b.id,
        text: `${b.mint} cleared at $${b.clearingPrice!.toFixed(3)} per 1M (${p.name})`,
        amount: b.ledger.proceeds,
      });
    });
  state.fills
    .filter((f) => f.at > now - 2 * DAY)
    .forEach((f) => {
      const b = state.blocks.find((x) => x.id === f.blockId)!;
      activity({ kind: "fill", at: f.at, blockId: f.blockId, text: `${(f.quantity / MILLION).toFixed(0)}M ${b.mint} resold at $${f.price.toFixed(3)}`, amount: valueOf(f.quantity, f.price) });
    });
  state.activity.sort((a, b) => b.at - a.at);
  state.activity = state.activity.slice(0, 60);

  state.seq = seq;
  return state;
}
