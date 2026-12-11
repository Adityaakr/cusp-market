/**
 * Chain mode (NEXT_PUBLIC_CUSP_MODE=chain): the app talks to the CUSP Anchor
 * program (`protocol/programs/cusp`) through a
 * TypeScript client in `sdk/`.
 *
 * The program exists; its TypeScript client does not yet. Until it lands, this
 * adapter answers reads with empty results and refuses writes with a clear
 * message, so the app still renders in chain mode. When `sdk/` exists, replace
 * the body of `createChainClient` with:
 *
 *   return new CuspClient({ rpcUrl: CHAIN_RPC_URL });   // from "@/sdk"
 *
 * The interface in `lib/cusp/types.ts` is the contract both sides implement.
 * How its writes map onto program instructions:
 *   registerProvider → register_provider     addBond     → top_up_bond
 *   listBlock        → list_block            commitBid   → commit_bid
 *   revealBid        → reveal_bid            crankAuction→ clear_auction + settle_bid
 *   placeAsk         → list_resale           fillAsk     → buy_resale
 *   cancelAsk        → cancel_resale         openChannel → open_channel
 *   submitReceipt    → settle_channel (ed25519 precompile over the voucher)
 *   closeChannel     → request_close_channel + close_channel
 *   settleBlock      → settle_block + claim_refund
 * Prices cross the boundary as micro-USDC per 1M tokens (`microPrice` in
 * crypto.ts); the commitment and voucher bytes already match the program.
 */
import type { CuspClient, TxResult } from "./types";

export const CHAIN_RPC_URL = process.env.NEXT_PUBLIC_SOLANA_RPC_URL ?? "http://127.0.0.1:8899";

class ChainUnavailableError extends Error {
  constructor() {
    super("Chain mode needs the CUSP protocol client (sdk/). Run with NEXT_PUBLIC_CUSP_MODE=local until it lands.");
  }
}

const refuse = async <T,>(): Promise<TxResult<T>> => {
  throw new ChainUnavailableError();
};

export function createChainClient(): CuspClient {
  return {
    mode: "chain",
    network: `Chain · ${CHAIN_RPC_URL.replace(/^https?:\/\//, "")}`,
    subscribe: () => () => {},
    getMarketStats: async () => ({
      openAuctions: 0,
      liveBlocks: 0,
      primaryVolume: 0,
      resaleVolume: 0,
      tokensSold: 0,
      tokensDelivered: 0,
      escrowHeld: 0,
      bondsPosted: 0,
      feesCollected: 0,
      avgDiscount: 0,
    }),
    listProviders: async () => [],
    getProvider: async () => null,
    getProviderByOwner: async () => null,
    listBlocks: async () => [],
    getBlock: async () => null,
    getCurve: async () => [],
    listAsks: async () => [],
    listFills: async () => [],
    getUsdcBalance: async () => 0,
    listHoldings: async () => [],
    listBids: async () => [],
    listChannels: async () => [],
    listReceipts: async () => [],
    listModelUsage: async () => [],
    listActivity: async () => [],
    registerProvider: refuse,
    addBond: refuse,
    listBlock: refuse,
    commitBid: refuse,
    revealBid: refuse,
    crankAuction: refuse,
    placeAsk: refuse,
    cancelAsk: refuse,
    fillAsk: refuse,
    openChannel: refuse,
    closeChannel: refuse,
    submitReceipt: refuse,
    settleBlock: refuse,
    requestUsdc: refuse,
  };
}
