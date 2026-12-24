"use client";

/**
 * Quickstart stepper: 1 Sign in, 2 Get free credits, 3 Create an API key, 4 Make your first call. Each step is done from real state
 * (a gateway session, an active key, a request in Activity); the first unfinished step is the active one and holds
 * its action. With sample data nothing is tracked, so no step claims to be done.
 */
import { useWallet } from "@solana/wallet-adapter-react";
import { useState, type ReactNode } from "react";
import { ModelBar } from "@/components/developers/ModelBar";
import bar from "@/components/developers/ModelBar.module.css";
import { useModelChoice } from "@/components/developers/model-choice";
import { curlCall } from "@/components/developers/samples";
import type { ApiModel, ApiNewKey } from "@/lib/cusp/api-types";
import { BUILD_API_URL } from "@/lib/cusp/config";
import { canClaim } from "@/lib/cusp/credits";
import { microCredits } from "@/lib/cusp/format";
import { ClaimCredits } from "../account/ClaimCredits";
import { useAction, useApi, useCopy, useQuery } from "../api";
import { ActionButton, MiniButton, MiniLink, cx } from "../ui";
import { useWalletModal } from "../wallet/WalletButton";
import { CodePanel } from "../agents/CodePanel";
import { KeyReveal } from "../account/KeyReveal";
import { Snippets } from "./Snippets";
import styles from "./Overview.module.css";

export function Quickstart({ models }: { models: ApiModel[] | null }) {
  const { api, session, signIn, signingIn, bump } = useApi();
  const { publicKey } = useWallet();
  const modal = useWalletModal();
  const { run, pending } = useAction();
  const [created, setCreated] = useState<ApiNewKey | null>(null);
  const live = api.source === "live";
  const token = session?.token ?? null;
  const keys = useQuery((a) => a.keys(token), [token], { enabled: live && !!token });
  const usage = useQuery((a) => a.usage(token, { limit: 1 }), [token], { enabled: live && !!token, refreshMs: 15_000 });
  const account = useQuery((a) => a.account(token), [token], { enabled: live && !!token });

  const base = api.baseUrl ?? BUILD_API_URL;
  const signedIn = live && !!session;
  const hasKey = signedIn && (!!created || (keys.data ?? []).some((k) => !k.revoked_at));
  const called = signedIn && (usage.data?.length ?? 0) > 0;
  const balance = account.data?.balance ?? null;
  const funded = signedIn && !!balance && (!canClaim(balance) || called);
  const done = [signedIn, funded, hasKey, called];
  const active = live ? done.findIndex((d) => !d) : -1;

  async function createKey() {
    const k = await run("key", () => api.createKey(session!.token, "quickstart"), "Key created. Copy it now: it is not shown again.");
    if (k) {
      setCreated(k);
      bump();
    }
  }

  return (
    <ol className={styles.stepper}>
      <Step n={1} title="Sign in" done={done[0]!} active={active === 0}>
        <p>{signedIn ? "This browser holds a session for your wallet." : "Connect a Solana wallet and sign one short message. No transaction, no fee."}</p>
        {!signedIn && live ? (
          <div className={styles.stepActions}>
            {publicKey ? (
              <ActionButton busy={signingIn} onClick={() => void signIn()}>
                Sign in
              </ActionButton>
            ) : (
              <ActionButton onClick={modal.open}>Connect wallet</ActionButton>
            )}
          </div>
        ) : null}
      </Step>

      <Step n={2} title="Get free credits" done={done[1]!} active={active === 1}>
        <p>{funded ? `You have ${microCredits(balance!.creditsMicro)} of credits. Requests are billed per token from them.` : "Claim free credits for this wallet. They pay for your first requests."}</p>
        {signedIn && balance && canClaim(balance) ? <ClaimCredits onClaimed={() => account.reload()} /> : null}
      </Step>

      <Step n={3} title="Create an API key" done={done[2]!} active={active === 2}>
        <p>{hasKey ? "You have an active key. Manage keys on the API keys page." : "Your apps and agents send it as the Bearer token. It is shown once, so copy it when it appears."}</p>
        {created ? <KeyReveal created={created} /> : null}
        <div className={styles.stepActions}>
          {signedIn && !hasKey ? (
            <ActionButton busy={pending === "key"} onClick={() => void createKey()}>
              Create key
            </ActionButton>
          ) : null}
          <MiniLink href="/app/keys">{hasKey ? "Manage keys" : "API keys page"}</MiniLink>
        </div>
      </Step>

      <Step n={4} title="Make your first call" done={done[3]!} active={active === 3} last>
        <p>{called ? "Your requests and their receipts are in Activity." : "Run the curl with your key in CUSP_API_KEY, or point the SDK or agent you already use at these addresses."}</p>
        <Address label="Base URL" url={`${base}/v1`} />
        <Address label="MCP URL" url={`${base}/mcp`} />
        <FirstCall models={models} base={base} secret={created?.key} />
        <div className={styles.stepActions}>
          <MiniLink href="/app/playground">Or try the playground</MiniLink>
          {called ? <MiniLink href="/app/activity">See activity</MiniLink> : null}
        </div>
      </Step>
      {!live ? <li className={styles.stepNote}>Sample data: connect a gateway in Settings and your progress shows here.</li> : null}
    </ol>
  );
}

/** One address to paste, with its own Copy button. */
function Address({ label, url }: { label: string; url: string }) {
  const copy = useCopy();
  return (
    <div className={styles.secret}>
      <span className={styles.secretLabel}>{label}</span>
      <code>{url}</code>
      <MiniButton onClick={() => copy(url, `${label} copied`)}>Copy</MiniButton>
    </div>
  );
}

/** A curl to run now for the picked model, then the same call in code. A key made in this visit is already in the curl. */
function FirstCall({ models, base, secret }: { models: ApiModel[] | null; base: string; secret?: string }) {
  const choice = useModelChoice(models);
  const stream = choice.thinking === "always" || choice.thinking === "auto";
  const input = { baseUrl: base, model: choice.id, prompt: "Say hello in five words.", stream };
  const curl = curlCall({ ...input, apiUrl: base });
  return (
    <>
      <div className={bar.stack}>
        <ModelBar choice={choice} />
        <CodePanel kind="terminal" label="Run it in your terminal" lang="sh" code={secret ? curl.replace("$CUSP_API_KEY", secret) : curl} secret={secret} />
      </div>
      <Snippets input={input} kinds={["ts", "py", "mcp"]} />
    </>
  );
}

function Step({ n, title, done, active, last, children }: { n: number; title: string; done: boolean; active: boolean; last?: boolean; children: ReactNode }) {
  return (
    <li className={cx(styles.step, done && styles.stepDone, active && styles.stepActive, last && styles.stepLast)} aria-current={active ? "step" : undefined}>
      <span className={styles.stepDot} aria-hidden="true">
        {done ? (
          <svg width="14" height="14" viewBox="0 0 14 14">
            <path d="M3 7.5 5.8 10 11 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        ) : (
          n
        )}
      </span>
      <div className={styles.stepBody}>
        <h3 className={styles.stepTitle}>
          {title}
          {done ? <span className={styles.stepDoneTag}>Done</span> : null}
          <span className="sr-only">{done ? " (done)" : active ? " (next)" : ""}</span>
        </h3>
        {children}
      </div>
    </li>
  );
}
