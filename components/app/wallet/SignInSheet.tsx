"use client";

/**
 * The sign-in dialog. First a wallet made from a passkey (lib/cusp/passkey.ts): new, or the one this browser or a
 * synced device already has. Then email (Privy, when it is set up). Then the external Solana wallets: the ones this
 * browser has, by Wallet Standard, then well-known ones with an install link, or on a phone a link that opens CUSP in
 * the wallet's app. Only the wallet that is picked is ever asked to connect. Where passkeys cannot make a wallet, the
 * browser wallet takes their place, with its recovery key shown once it is made. Keys from earlier CUSP accounts that
 * this browser still holds stay reachable at the end.
 */
import { WalletReadyState, type WalletName } from "@solana/wallet-adapter-base";
import { useWallet } from "@solana/wallet-adapter-react";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { savedAccountEmails } from "@/lib/cusp/account";
import { browserWallets, createBrowserWallet, importBrowserWallet, openBrowserWallet } from "@/lib/cusp/browser-wallet";
import type { KeyPair } from "@/lib/cusp/crypto";
import { addr } from "@/lib/cusp/format";
import { createPasskey, exportKey, namePasskey, openPasskey, passkeysMayWork, readPasskeyHint, savePasskeyHint, type PasskeyError, type PasskeyHint } from "@/lib/cusp/passkey";
import { PRIVY_WALLET_NAME } from "@/lib/cusp/privy";
import { missingWallets } from "@/lib/cusp/wallet-list";
import { useEmailSignIn } from "../privy/PrivyHost";
import { ActionButton, cx } from "../ui";
import { AccountWalletName, type AccountAdapter } from "./AccountAdapter";
import { BrowserWalletName, PasskeyWalletName, type BuiltInWalletAdapter } from "./BuiltInWallet";
import { LOCAL_WALLET_KEY, LocalWalletName } from "./LocalWalletAdapter";
import { KeyText } from "./KeyText";
import styles from "./WalletButton.module.css";

/** CUSP's own adapters: registered so saved sessions reconnect, offered in their own places and not as wallets. */
const OWN: readonly string[] = [AccountWalletName, LocalWalletName, PRIVY_WALLET_NAME, PasskeyWalletName, BrowserWalletName];

type Step =
  | { at: "start" }
  /** The passkey is saved; opening it once shows that it brings the wallet back. */
  | { at: "confirm"; credentialId: string; userId: Uint8Array }
  | { at: "import" }
  | { at: "backup"; wallet: KeyPair; secret: string };

type Saved = { hint: PasskeyHint | null; browser: string[]; emails: string[]; browserKey: boolean; touch: boolean; page: string };
const NOTHING: Saved = { hint: null, browser: [], emails: [], browserKey: false, touch: false, page: "" };

export function SignInSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  return <AnimatePresence>{open ? <Sheet onClose={onClose} /> : null}</AnimatePresence>;
}

function Sheet({ onClose }: { onClose: () => void }) {
  const { wallets, select, publicKey } = useWallet();
  const email = useEmailSignIn();
  const [step, setStep] = useState<Step>({ at: "start" });
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** Null until known; false puts the browser wallet in the passkey's place. */
  const [passkeys, setPasskeys] = useState<boolean | null>(null);
  const [saved, setSaved] = useState<Saved>(NOTHING);
  const [key, setKey] = useState("");
  const dialog = useRef<HTMLDivElement>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    dialog.current?.focus();
    void passkeysMayWork().then((ok) => alive.current && setPasskeys(ok));
    void browserWallets().then((browser) => alive.current && setSaved((s) => ({ ...s, browser })));
    try {
      const keys = Array.from({ length: window.localStorage.length }, (_, i) => window.localStorage.key(i) ?? "");
      setSaved((s) => ({ ...s, hint: readPasskeyHint(), emails: savedAccountEmails(keys), browserKey: !!window.localStorage.getItem(LOCAL_WALLET_KEY) }));
    } catch {
      // Storage blocked: nothing saved to offer.
    }
    setSaved((s) => ({ ...s, touch: window.matchMedia("(pointer: coarse)").matches, page: window.location.href }));
    return () => {
      alive.current = false;
    };
  }, []);

  // A wallet that was just made is not signed in until its recovery key is on screen, so that step has no way out but on.
  const locked = step.at === "backup";
  const close = useCallback(() => {
    if (!locked) onClose();
  }, [locked, onClose]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  // Email sign-in ends in Privy's window, not here: once another address is connected this dialog has done its job.
  const address = publicKey?.toBase58() ?? null;
  const [before] = useState(address);
  useEffect(() => {
    if (address && address !== before) onClose();
  }, [address, before, onClose]);

  const choose = (name: WalletName) => {
    select(name);
    onClose();
  };
  const use = (name: WalletName, wallet: KeyPair) => {
    (wallets.find((w) => w.adapter.name === name)?.adapter as unknown as BuiltInWalletAdapter).prime(wallet);
    choose(name);
  };

  /** Runs one step at a time and says what went wrong. Its result is dropped if the dialog closed meanwhile. */
  async function run(what: string, work: () => Promise<void>) {
    if (busy) return;
    setBusy(what);
    setProblem(null);
    try {
      await work();
    } catch (e) {
      if (!alive.current) return;
      if ((e as PasskeyError).problem === "unsupported") setPasskeys(false);
      setProblem(e instanceof Error ? e.message : "That did not work. Try again.");
    } finally {
      if (alive.current) setBusy(null);
    }
  }

  async function finishPasskey(o: { credentialId?: string; expect?: string; userId?: Uint8Array }) {
    const { wallet, credentialId } = await openPasskey(o);
    if (!alive.current) return;
    savePasskeyHint({ address: wallet.address, credentialId });
    if (o.userId) namePasskey(o.userId, wallet.address);
    use(PasskeyWalletName, wallet);
  }
  const makePasskey = () =>
    run("create", async () => {
      const made = await createPasskey();
      if (!alive.current) return;
      setStep({ at: "confirm", ...made });
      await finishPasskey(made);
    });
  const backUp = (wallet: KeyPair) => {
    if (alive.current) setStep({ at: "backup", wallet, secret: exportKey(wallet) });
  };

  const listed = wallets.filter((w) => !OWN.includes(w.adapter.name) && (w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable));
  const missing = missingWallets(listed.map((w) => w.adapter.name));
  const accountAdapter = wallets.find((w) => w.adapter.name === AccountWalletName)?.adapter as AccountAdapter | undefined;
  const iconOf = (name: string) => wallets.find((w) => w.adapter.name === name)?.adapter.icon;
  const { hint } = saved;

  return (
    <motion.div className={styles.overlay} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={close}>
      <motion.div
        ref={dialog}
        tabIndex={-1}
        className={styles.modal}
        role="dialog"
        aria-modal="true"
        aria-labelledby="cusp-signin-title"
        initial={{ opacity: 0, y: 30, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 20, scale: 0.98 }}
        transition={{ type: "spring", duration: 0.5, bounce: 0.15 }}
        onClick={(e) => e.stopPropagation()}
      >
        {step.at === "start" ? (
          <>
            <Head title="Sign in to CUSP" onClose={close}>
              Signing in proves an address is yours. It costs nothing and moves no funds.
            </Head>

            {passkeys === false ? (
              <section className={styles.lead}>
                <Option
                  primary
                  icon={<PasskeyIcon />}
                  name="Create a wallet in this browser"
                  note="No extension. You save one recovery key."
                  busy={busy === "browser"}
                  onClick={() => run("browser", async () => backUp(await createBrowserWallet()))}
                />
                <div className={styles.quiet}>
                  <button type="button" className={styles.textButton} disabled={!!busy} onClick={() => run("other", () => finishPasskey({}))}>
                    Sign in with a passkey instead
                  </button>
                </div>
                <p className={styles.fine}>
                  Passkeys cannot make a wallet in this browser, so the key is kept encrypted in it instead. It does not sync, and clearing the site&apos;s data deletes it. Keep large amounts in a hardware or extension wallet.
                </p>
              </section>
            ) : (
              <section className={styles.lead}>
                {hint ? (
                  <>
                    <Option primary icon={<PasskeyIcon />} name="Sign in with passkey" note={`Opens ${addr(hint.address)}`} busy={busy === "open"} onClick={() => run("open", () => finishPasskey({ credentialId: hint.credentialId, expect: hint.address }))} />
                    <div className={styles.quiet}>
                      <button type="button" className={styles.textButton} disabled={!!busy} onClick={() => run("other", () => finishPasskey({}))}>
                        Use another passkey
                      </button>
                      <button type="button" className={styles.textButton} disabled={!!busy} onClick={() => void makePasskey()}>
                        Create a new wallet
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <Option primary icon={<PasskeyIcon />} name="Create a wallet with a passkey" note="No extension, no seed phrase" busy={busy === "create"} disabled={passkeys === null} onClick={() => void makePasskey()} />
                    <Option icon={<PasskeyIcon />} name="Sign in with passkey" note="Opens the wallet you already made" busy={busy === "open"} disabled={passkeys === null} onClick={() => run("open", () => finishPasskey({}))} />
                  </>
                )}
                <p className={styles.fine}>
                  Your passkey makes the key each time you approve something. CUSP never stores it. The same wallet opens wherever the passkey syncs, and deleting the passkey deletes the wallet, so keep large amounts in a hardware or extension wallet.
                </p>
              </section>
            )}
            <Problem text={problem} />

            {email.state !== "off" ? (
              <ul className={cx(styles.walletList, styles.email)}>
                <li>
                  <Option
                    icon={<EmailIcon />}
                    name="Continue with email"
                    note={email.state === "slow" ? "Email sign-in did not load. Try again." : "A code by email. Privy holds the wallet for you."}
                    busy={email.state === "loading"}
                    onClick={email.start}
                  />
                </li>
              </ul>
            ) : null}

            <Divider>or connect a wallet</Divider>
            {listed.length ? (
              <ul className={cx(styles.walletList, styles.installed)}>
                {listed.map((w) => (
                  <li key={w.adapter.name}>
                    <button type="button" className={styles.walletRow} onClick={() => choose(w.adapter.name)}>
                      <img src={w.adapter.icon} alt="" width={32} height={32} className={styles.walletIcon} />
                      <span className={styles.walletName}>{w.adapter.name}</span>
                      <span className={styles.walletState}>{w.readyState === WalletReadyState.Installed ? "Installed" : "Available"}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <ul className={styles.walletGrid}>
              {missing.map((w) => {
                const inApp = saved.touch && saved.page && w.browse ? w.browse(saved.page, new URL(saved.page).origin) : null;
                return (
                  <li key={w.name}>
                    <a className={cx(styles.walletRow, styles.walletMissing)} href={inApp ?? w.install} {...(inApp ? {} : { target: "_blank", rel: "noreferrer" })}>
                      <img src={w.logo} alt="" width={32} height={32} className={styles.walletIcon} />
                      <span className={styles.walletName}>{w.name}</span>
                      <span className={styles.walletState}>{inApp ? "Open app" : "Install"} ↗</span>
                    </a>
                  </li>
                );
              })}
            </ul>

            {saved.browser.length || saved.emails.length || saved.browserKey ? (
              <>
                <Divider>saved in this browser</Divider>
                <ul className={styles.walletList}>
                  {saved.browser.map((a) => (
                    <SavedRow key={a} icon={iconOf(BrowserWalletName)} name={addr(a)} state="Browser wallet" onClick={() => run("saved", async () => use(BrowserWalletName, await openBrowserWallet(a)))} />
                  ))}
                  {saved.emails.map((e) => (
                    <SavedRow
                      key={e}
                      icon={accountAdapter?.icon}
                      name={e}
                      state="Earlier account"
                      onClick={() => {
                        accountAdapter?.setEmail(e);
                        choose(AccountWalletName);
                      }}
                    />
                  ))}
                  {saved.browserKey ? <SavedRow icon={iconOf(LocalWalletName)} name="Browser key" state="Earlier key" onClick={() => choose(LocalWalletName)} /> : null}
                </ul>
                <p className={styles.fine}>Anyone who can use this browser profile can use these keys, and clearing site data deletes them.</p>
              </>
            ) : null}
            <button
              type="button"
              className={cx(styles.textButton, styles.importLink)}
              onClick={() => {
                setProblem(null);
                setStep({ at: "import" });
              }}
            >
              Import a recovery key
            </button>
          </>
        ) : step.at === "confirm" ? (
          <>
            <Head title="Confirm your passkey" onClose={close}>
              The passkey is saved. Use it once more, so we know it brings back the same wallet.
            </Head>
            <Problem text={problem} />
            <div className={styles.actions}>
              <ActionButton full busy={!!busy} onClick={() => void run("confirm", () => finishPasskey(step))}>
                Use passkey
              </ActionButton>
            </div>
          </>
        ) : step.at === "import" ? (
          <>
            <Head title="Import a recovery key" onClose={close}>
              Paste the private key of a Solana wallet. It is kept encrypted in this browser and sent nowhere.
            </Head>
            <form
              className={styles.importForm}
              onSubmit={(e) => {
                e.preventDefault();
                void run("import", async () => {
                  const wallet = await importBrowserWallet(key);
                  setKey("");
                  if (alive.current) use(BrowserWalletName, wallet);
                });
              }}
            >
              <input className={styles.keyInput} type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="Recovery key" aria-label="Recovery key" autoComplete="off" spellCheck={false} />
              <Problem text={problem} />
              <div className={styles.actions}>
                <ActionButton type="submit" full busy={!!busy} disabled={!key.trim()}>
                  Import and sign in
                </ActionButton>
              </div>
              <button
                type="button"
                className={styles.textButton}
                onClick={() => {
                  setKey("");
                  setProblem(null);
                  setStep({ at: "start" });
                }}
              >
                Back
              </button>
            </form>
          </>
        ) : (
          <>
            <Head title="Save your recovery key">
              This key is the only way back if this browser&apos;s data is cleared. Put it in a password manager. Anyone who has it can move your funds.
            </Head>
            <KeyText secret={step.secret} />
            <div className={styles.actions}>
              <ActionButton full onClick={() => use(BrowserWalletName, step.wallet)}>
                I saved it, sign in
              </ActionButton>
            </div>
          </>
        )}
      </motion.div>
    </motion.div>
  );
}

export function Head({ title, children, onClose }: { title: string; children: ReactNode; onClose?: () => void }) {
  return (
    <div className={styles.modalHead}>
      <div className={styles.titleRow}>
        <h2 className="t-title-24" id="cusp-signin-title">
          {title}
        </h2>
        {onClose ? (
          <button type="button" className={styles.close} onClick={onClose} aria-label="Close">
            ×
          </button>
        ) : null}
      </div>
      <p className={cx("t-body-14", styles.modalSub)}>{children}</p>
    </div>
  );
}

function Option({ icon, name, note, primary, busy, disabled, onClick }: { icon: ReactNode; name: string; note: string; primary?: boolean; busy?: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" className={cx(styles.walletRow, primary && styles.walletPrimary)} onClick={onClick} disabled={disabled || busy} aria-busy={busy || undefined}>
      <span className={styles.methodIcon} aria-hidden="true">
        {icon}
      </span>
      <span className={styles.option}>
        <span className={styles.walletName}>{name}</span>
        <span className={styles.optionNote}>{busy ? "Waiting…" : note}</span>
      </span>
    </button>
  );
}

function SavedRow({ icon, name, state, onClick }: { icon?: string; name: string; state: string; onClick: () => void }) {
  return (
    <li>
      <button type="button" className={styles.walletRow} onClick={onClick}>
        {icon ? <img src={icon} alt="" width={32} height={32} className={styles.walletIcon} /> : null}
        <span className={styles.walletName}>{name}</span>
        <span className={styles.walletState}>{state}</span>
      </button>
    </li>
  );
}

export function Problem({ text }: { text: string | null }) {
  return text ? (
    <p className={styles.problem} role="alert">
      {text}
    </p>
  ) : null;
}

function Divider({ children }: { children: ReactNode }) {
  return (
    <p className={styles.divider}>
      <span>{children}</span>
    </p>
  );
}

const line = { width: 22, height: 22, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round" } as const;

/** A person and a key: the sign most systems use for a passkey. */
function PasskeyIcon() {
  return (
    <svg {...line}>
      <circle cx="9" cy="8" r="3.6" />
      <path d="M3 19.5c.6-3.4 3-5.3 6-5.3 1 0 1.9.2 2.7.6" />
      <circle cx="17" cy="12.2" r="2.6" />
      <path d="M17 14.8v6l1.7-1.6M17 17.6l1.7-1.2" />
    </svg>
  );
}

function EmailIcon() {
  return (
    <svg {...line}>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m4 7 8 6 8-6" />
    </svg>
  );
}
