/**
 * The wallets built into CUSP, as Solana wallet adapters, so every screen uses them like an extension wallet:
 * - the passkey wallet: its key is made from the passkey at the moment of signing and dropped right after;
 * - the browser wallet: the fallback where passkeys cannot do that, its key kept encrypted in this browser.
 *
 * Connecting needs only the saved public address, so a reload brings the wallet back without a prompt. Every
 * transaction is shown first and approved in the app (lib/cusp/wallet-approval.ts), with the passkey for a passkey wallet.
 */
import {
  BaseMessageSignerWalletAdapter,
  WalletConnectionError,
  WalletNotConnectedError,
  WalletReadyState,
  WalletSignMessageError,
  WalletSignTransactionError,
  type TransactionOrVersionedTransaction,
  type WalletName,
} from "@solana/wallet-adapter-base";
import { PublicKey } from "@solana/web3.js";
import { askApproval } from "@/lib/cusp/wallet-approval";
import { browserWallets, openBrowserWallet } from "@/lib/cusp/browser-wallet";
import { sign, type KeyPair } from "@/lib/cusp/crypto";
import { openPasskey, readPasskeyHint, savePasskeyHint, wipe } from "@/lib/cusp/passkey";
import { checkSignInMessage } from "@/lib/cusp/siws-check";
import { transactionLines } from "@/lib/cusp/tx-summary";

export const PasskeyWalletName = "CUSP passkey wallet" as WalletName<"CUSP passkey wallet">;
export const BrowserWalletName = "CUSP browser wallet" as WalletName<"CUSP browser wallet">;

const svg = (inner: string) =>
  "data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#181818"/><g fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</g></svg>`,
  );

type LegacyTx = { serializeMessage(): Uint8Array; instructions: unknown[]; signatures: { publicKey: { toBase58(): string } }[]; addSignature(k: unknown, sig: Uint8Array): void };

/** How long the key from signing in may wait for the gateway's sign-in message. */
const PRIMED_MS = 60_000;

export abstract class BuiltInWalletAdapter extends BaseMessageSignerWalletAdapter {
  url = "https://cusp.fi/app";
  // The app builds legacy transactions only.
  readonly supportedTransactionVersions = null;
  protected address: string | null = null;
  protected _connecting = false;
  private primed: { wallet: KeyPair; timer: ReturnType<typeof setTimeout> } | null = null;

  /** The button on the approval dialog. */
  protected abstract readonly approveLabel: string;
  /** The saved address to open on connect. */
  protected abstract savedAddress(): Promise<string | null>;
  /** The key for `address`, for one use. */
  protected abstract unlock(address: string): Promise<KeyPair>;

  get publicKey(): PublicKey | null {
    return this.address ? new PublicKey(this.address) : null;
  }

  get connecting() {
    return this._connecting;
  }

  get readyState() {
    return typeof window === "undefined" ? WalletReadyState.Unsupported : WalletReadyState.Loadable;
  }

  /** Takes the wallet a sign-in just opened. Its key signs the gateway's message, once, and is then dropped. */
  prime(wallet: KeyPair): void {
    this.dropPrimed();
    this.primed = { wallet, timer: setTimeout(() => this.dropPrimed(), PRIMED_MS) };
    const was = this.address;
    this.address = wallet.address;
    // Already connected with another of these wallets: tell the app the address changed.
    if (was && was !== wallet.address) this.emit("connect", this.publicKey!);
  }

  private dropPrimed(): KeyPair | null {
    const p = this.primed;
    this.primed = null;
    if (!p) return null;
    clearTimeout(p.timer);
    wipe(p.wallet);
    return null;
  }

  async connect(): Promise<void> {
    this._connecting = true;
    try {
      // Always asynchronous, like an extension wallet, so React has attached its listeners.
      const address = this.address ?? (await this.savedAddress());
      await new Promise((r) => setTimeout(r, 0));
      if (!address) throw new WalletConnectionError("This browser has no saved CUSP wallet. Sign in again.");
      this.address = address;
      this.emit("connect", this.publicKey!);
    } finally {
      this._connecting = false;
    }
  }

  async disconnect(): Promise<void> {
    this.dropPrimed();
    this.address = null;
    this.emit("disconnect");
  }

  async signTransaction<T extends TransactionOrVersionedTransaction<this["supportedTransactionVersions"]>>(tx: T): Promise<T> {
    const address = this.address;
    if (!address) throw new WalletNotConnectedError();
    try {
      const l = tx as unknown as LegacyTx;
      const message = Uint8Array.from(l.serializeMessage());
      const slot = l.signatures.find((s) => s.publicKey.toBase58() === address);
      if (!slot) throw new Error("This transaction does not need this wallet's signature.");
      const signature = await askApproval({ title: "Approve this transaction", lines: transactionLines(l), address, approve: this.approveLabel }, async () => {
        const wallet = await this.unlock(address);
        try {
          return sign(message, wallet.secret);
        } finally {
          wipe(wallet);
        }
      });
      l.addSignature(slot.publicKey, signature);
      return tx;
    } catch (e) {
      throw new WalletSignTransactionError((e as Error).message, e);
    }
  }

  /** Signs only a CUSP sign-in message for this site and this address; the app asks a built-in wallet for no other. */
  async signMessage(message: Uint8Array): Promise<Uint8Array> {
    const address = this.address;
    if (!address) throw new WalletNotConnectedError();
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(message);
    } catch {
      throw new WalletSignMessageError("The CUSP wallet signs only CUSP sign-in messages.");
    }
    const problem = checkSignInMessage(text, { address, host: window.location.host });
    if (problem) throw new WalletSignMessageError(`${problem} The CUSP wallet did not sign it.`);
    if (this.primed?.wallet.address === address) {
      const signature = sign(message, this.primed.wallet.secret);
      this.dropPrimed();
      return signature;
    }
    try {
      return await askApproval({ title: "Sign in again", lines: ["Proves this address is yours", "Costs nothing and moves no funds"], address, approve: this.approveLabel }, async () => {
        const wallet = await this.unlock(address);
        try {
          return sign(message, wallet.secret);
        } finally {
          wipe(wallet);
        }
      });
    } catch (e) {
      throw new WalletSignMessageError((e as Error).message, e);
    }
  }

  /** The key itself, for the person to back up or move. Called from a click that says so. */
  reveal(): Promise<KeyPair> {
    if (!this.address) throw new WalletNotConnectedError();
    return this.unlock(this.address);
  }
}

export class PasskeyWalletAdapter extends BuiltInWalletAdapter {
  name = PasskeyWalletName as WalletName;
  icon = svg('<circle cx="11.5" cy="13" r="4.5"/><path d="m15 16 8 8M19.5 20.5l2.5-2.5"/>');
  protected readonly approveLabel = "Approve with passkey";

  protected async savedAddress() {
    return readPasskeyHint()?.address ?? null;
  }

  protected async unlock(address: string): Promise<KeyPair> {
    const hint = readPasskeyHint();
    const known = hint?.address === address ? hint.credentialId : undefined;
    const { wallet, credentialId } = await openPasskey({ credentialId: known, expect: address });
    if (!known) savePasskeyHint({ address, credentialId });
    return wallet;
  }
}

/** Which of this browser's wallets was opened last. */
const ACTIVE_KEY = "cusp.browser-wallet";

export class BrowserWalletAdapter extends BuiltInWalletAdapter {
  name = BrowserWalletName as WalletName;
  icon = svg('<rect x="8" y="10" width="16" height="12" rx="2"/><path d="M19 16h.01M8 13.5h16"/>');
  protected readonly approveLabel = "Approve";

  prime(wallet: KeyPair): void {
    window.localStorage.setItem(ACTIVE_KEY, wallet.address);
    super.prime(wallet);
  }

  protected async savedAddress() {
    const held = await browserWallets();
    const last = window.localStorage.getItem(ACTIVE_KEY);
    return held.find((a) => a === last) ?? held[0] ?? null;
  }

  protected unlock(address: string): Promise<KeyPair> {
    return openBrowserWallet(address);
  }
}
