/**
 * "CUSP local wallet": a browser-held Ed25519 keypair exposed through the
 * Solana wallet adapter, so the app works end to end without an extension.
 * It signs messages (bid commitments, channel authorisations) and transactions
 * (chain mode on a local validator). The secret lives in localStorage: local
 * test use only.
 */
import {
  BaseMessageSignerWalletAdapter,
  WalletNotConnectedError,
  WalletReadyState,
  WalletSignMessageError,
  WalletSignTransactionError,
  type TransactionOrVersionedTransaction,
  type WalletName,
} from "@solana/wallet-adapter-base";
import { PublicKey } from "@solana/web3.js";
import { base58Decode, base58Encode, generateKeypair, keypairFromSecret, sign, type KeyPair } from "@/lib/cusp/crypto";
import { checkSignInMessage } from "@/lib/cusp/siws-check";

export const LocalWalletName = "CUSP Local Wallet" as WalletName<"CUSP Local Wallet">;
/** Where the browser key is kept. The sign-in sheet offers this adapter only when a key is already saved here. */
export const LOCAL_WALLET_KEY = "cusp.local.wallet";
const STORAGE_KEY = LOCAL_WALLET_KEY;

const ICON =
  "data:image/svg+xml;base64," +
  (typeof btoa === "function"
    ? btoa(
        '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#181818"/><path d="M9 11h14v10H9z" fill="none" stroke="#fff" stroke-width="2"/><circle cx="19" cy="16" r="1.6" fill="#fff"/></svg>',
      )
    : "");

export class LocalWalletAdapter extends BaseMessageSignerWalletAdapter {
  name: WalletName = LocalWalletName;
  url = "https://solana.com";
  icon: string = ICON;
  readonly supportedTransactionVersions = null;
  protected keypair: KeyPair | null = null;
  protected _connecting = false;

  get publicKey(): PublicKey | null {
    return this.keypair ? new PublicKey(this.keypair.address) : null;
  }

  get connecting() {
    return this._connecting;
  }

  get readyState() {
    return typeof window === "undefined" ? WalletReadyState.Unsupported : WalletReadyState.Loadable;
  }

  /** The address, for display before the PublicKey is built. */
  get address(): string | null {
    return this.keypair?.address ?? null;
  }

  async connect(): Promise<void> {
    this._connecting = true;
    try {
      // Resolve asynchronously, like an extension wallet, so React has attached its listeners.
      await new Promise((r) => setTimeout(r, 0));
      if (this.keypair) {
        this.emit("connect", this.publicKey!);
        return;
      }
      this.keypair = this.loadOrCreate(this.storageKey());
      this.emit("connect", this.publicKey!);
    } finally {
      this._connecting = false;
    }
  }

  /** Where this adapter keeps its secret key. */
  protected storageKey(): string {
    return STORAGE_KEY;
  }

  protected loadOrCreate(key: string): KeyPair {
    const saved = window.localStorage.getItem(key);
    const kp = saved ? keypairFromSecret(base58Decode(saved)) : generateKeypair();
    if (!saved) window.localStorage.setItem(key, base58Encode(kp.secret));
    return kp;
  }

  async disconnect(): Promise<void> {
    this.keypair = null;
    this.emit("disconnect");
  }

  async signTransaction<T extends TransactionOrVersionedTransaction<this["supportedTransactionVersions"]>>(tx: T): Promise<T> {
    if (!this.keypair) throw new WalletNotConnectedError();
    try {
      return signAny(tx, this.keypair);
    } catch (e) {
      throw new WalletSignTransactionError((e as Error).message, e);
    }
  }

  async signAllTransactions<T extends TransactionOrVersionedTransaction<this["supportedTransactionVersions"]>>(txs: T[]): Promise<T[]> {
    return Promise.all(txs.map((t) => this.signTransaction(t)));
  }

  /**
   * Signs only a CUSP sign-in message for this site and this key (checkSignInMessage): the app asks this wallet for
   * nothing else, so anything else a gateway sends is refused rather than signed blind.
   */
  async signMessage(message: Uint8Array): Promise<Uint8Array> {
    if (!this.keypair) throw new WalletNotConnectedError();
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(message);
    } catch {
      throw new WalletSignMessageError("The built-in wallet signs only CUSP sign-in messages.");
    }
    const problem = checkSignInMessage(text, { address: this.keypair.address, host: window.location.host });
    if (problem) throw new WalletSignMessageError(`${problem} The built-in wallet did not sign it.`);
    return sign(message, this.keypair.secret);
  }
}

type KeyLike = { toBase58(): string };
type LegacyTx = { serializeMessage(): Uint8Array; signatures: { publicKey: KeyLike }[]; addSignature(k: KeyLike, sig: Uint8Array): void };
type VersionedTx = { version: unknown; message: { serialize(): Uint8Array; staticAccountKeys: KeyLike[] }; signatures: Uint8Array[] };

/**
 * Signs a legacy or versioned transaction from any web3.js copy (the app's and
 * the SDK's differ) by shape: ed25519 over the serialized message, placed in
 * this key's signature slot.
 */
function signAny<T>(tx: T, kp: KeyPair): T {
  if (tx && typeof tx === "object" && "version" in tx) {
    const v = tx as unknown as VersionedTx;
    const i = v.message.staticAccountKeys.findIndex((k) => k.toBase58() === kp.address);
    if (i < 0) throw new Error("This transaction does not need the local wallet's signature.");
    v.signatures[i] = sign(v.message.serialize(), kp.secret);
    return tx;
  }
  const l = tx as unknown as LegacyTx;
  const message = l.serializeMessage();
  const slot = l.signatures.find((s) => s.publicKey.toBase58() === kp.address);
  if (!slot) throw new Error("This transaction does not need the local wallet's signature.");
  l.addSignature(slot.publicKey, sign(message, kp.secret));
  return tx;
}
