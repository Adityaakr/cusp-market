import { PublicKey } from "@solana/web3.js";

import { CUSP_PROGRAM_ID, SEEDS } from "./constants";
import { modelHash } from "./crypto";

const enc = (s: string) => new TextEncoder().encode(s);

function u64le(n: bigint | number): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(n), true);
  return b;
}

/** Program-derived addresses, mirroring the seeds in `protocol/programs/cusp/src/state.rs`. */
export class CuspPdas {
  constructor(readonly programId: PublicKey = CUSP_PROGRAM_ID) {}

  private find(seeds: Uint8Array[]): PublicKey {
    return PublicKey.findProgramAddressSync(seeds, this.programId)[0];
  }

  /** The event-CPI authority every instruction passes (events are self-CPIs signed by it, `emit_cpi!`). */
  eventAuthority(): PublicKey {
    return this.find([enc("__event_authority")]);
  }
  config(): PublicKey {
    return this.find([enc(SEEDS.config)]);
  }
  treasury(): PublicKey {
    return this.find([enc(SEEDS.treasury)]);
  }
  model(modelId: string): PublicKey {
    return this.find([enc(SEEDS.model), modelHash(modelId)]);
  }
  provider(authority: PublicKey): PublicKey {
    return this.find([enc(SEEDS.provider), authority.toBytes()]);
  }
  bondVault(provider: PublicKey): PublicKey {
    return this.find([enc(SEEDS.bond), provider.toBytes()]);
  }
  block(provider: PublicKey, blockId: bigint | number): PublicKey {
    return this.find([enc(SEEDS.block), provider.toBytes(), u64le(blockId)]);
  }
  claimMint(block: PublicKey): PublicKey {
    return this.find([enc(SEEDS.claim), block.toBytes()]);
  }
  escrow(block: PublicKey): PublicKey {
    return this.find([enc(SEEDS.escrow), block.toBytes()]);
  }
  book(block: PublicKey): PublicKey {
    return this.find([enc(SEEDS.book), block.toBytes()]);
  }
  bid(block: PublicKey, bidder: PublicKey): PublicKey {
    return this.find([enc(SEEDS.bid), block.toBytes(), bidder.toBytes()]);
  }
  channel(block: PublicKey, owner: PublicKey): PublicKey {
    return this.find([enc(SEEDS.channel), block.toBytes(), owner.toBytes()]);
  }
  channelVault(channel: PublicKey): PublicKey {
    return this.find([enc(SEEDS.channelVault), channel.toBytes()]);
  }
  listing(block: PublicKey, seller: PublicKey, listingId: bigint | number): PublicKey {
    return this.find([enc(SEEDS.listing), block.toBytes(), seller.toBytes(), u64le(listingId)]);
  }
  listingVault(listing: PublicKey): PublicKey {
    return this.find([enc(SEEDS.listingVault), listing.toBytes()]);
  }
}

export const pdas = new CuspPdas();
