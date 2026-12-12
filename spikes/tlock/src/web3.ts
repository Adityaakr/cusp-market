// bidCommitment (sdk/src/crypto.ts) only calls toBytes() on its keys, so this spike's own copy of web3.js is enough.
export { PublicKey } from "@solana/web3.js";
