"use client";

/** API keys: create one (shown once, copy it), use it in the language you work in, see when each was last used, revoke.
 *  How to use a key and the limits show signed out too. */
import Link from "next/link";
import { useState, type FormEvent } from "react";
import type { ApiNewKey } from "@/lib/cusp/api-types";
import { BUILD_API_URL } from "@/lib/cusp/config";
import { dateTime, relTime } from "@/lib/cusp/format";
import { pickLiveModel } from "@/lib/cusp/live-model";
import { CodePanel } from "../agents/CodePanel";
import { useAction, useApi, useNow, useQuery } from "../api";
import { Snippets } from "../overview/Snippets";
import { SignInGate } from "../SignInGate";
import { ActionButton, Empty, ErrorNote, Field, Input, KV, MiniButton, MiniLink, PageHeader, Panel, Skeleton, SourceTag, StatusTag, ui } from "../ui";
import pages from "../pages.module.css";
import styles from "./Account.module.css";

export function KeysView() {
  const { api } = useApi();
  return (
    <>
      <PageHeader
        eyebrow="developer"
        title="API keys"
        tag={<SourceTag source={api.source} />}
        description="Use a key as the Bearer token with the SDK or agent you already use: drop-in, change the base URL. Requests are billed to your credits. A key is shown once, when you create it."
      />
      <SignInGate title="Sign in to manage keys" body="Keys belong to your account. Sign in with your wallet to create and revoke them.">
        <KeysBody />
      </SignInGate>
      <UseAKey />
    </>
  );
}

/** Public: what to do with a key, and what it is held to. */
function UseAKey() {
  const { api } = useApi();
  const catalogue = useQuery((a) => a.models(), []);
  return (
    <section className={pages.section}>
      <div className={pages.twoColWide}>
        <Panel title="Use a key" subtitle="Set CUSP_API_KEY, then run one of these. The model is one that is live now.">
          <Snippets input={{ baseUrl: api.baseUrl ?? BUILD_API_URL, model: pickLiveModel(catalogue.data), prompt: "Say hello in five words." }} />
        </Panel>
        <Panel title="Limits" actions={<MiniLink href="/docs/api">API reference</MiniLink>}>
          <KV
            rows={[
              ["Requests per key", "120 a minute"],
              ["Requests per account", "240 a minute"],
              ["Spend per account", "1 USDC a day"],
              ["Active keys", "20"],
              ["Request size", "1 MB"],
            ]}
          />
          <p className={pages.fine} style={{ marginTop: 12 }}>
            Requests also stop when credits run out. No account? An agent can <Link className={ui.linkish} href="/docs/x402">pay per request</Link> instead.
          </p>
        </Panel>
      </div>
    </section>
  );
}

function KeysBody() {
  const { api, session, bump } = useApi();
  const keys = useQuery((a) => a.keys(session?.token ?? null), [session?.token]);
  const { run, pending } = useAction();
  const now = useNow(60_000);
  const [name, setName] = useState("");
  const [created, setCreated] = useState<ApiNewKey | null>(null);
  const sample = api.source === "sample";

  async function create(e: FormEvent) {
    e.preventDefault();
    const k = await run("create", () => api.createKey(session!.token, name.trim() || "default"), "Key created. Copy it now: it is not shown again.");
    if (k) {
      setCreated(k);
      setName("");
      bump();
    }
  }

  const active = (keys.data ?? []).filter((k) => !k.revoked_at);
  const revoked = (keys.data ?? []).filter((k) => k.revoked_at);

  return (
    <>
      <section className={pages.section}>
          <Panel title="Create a key">
            <form className={pages.form} onSubmit={create}>
              <Field label="Name" htmlFor="key-name" hint="So you can tell keys apart, such as the app or agent that uses it.">
                <Input id="key-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="my-agent" maxLength={64} disabled={sample} />
              </Field>
              <div>
                <ActionButton type="submit" busy={pending === "create"} disabled={sample}>
                  Create key
                </ActionButton>
              </div>
              {sample ? <p className={pages.fine}>Sample data: connect a gateway in Settings to create real keys.</p> : null}
            </form>
            {created ? (
              <div className={styles.once} role="status">
                <p>
                  <b>{created.name}</b>: copy this key now. CUSP stores only its hash, so it cannot be shown again.
                </p>
                <CodePanel kind="terminal" label="terminal" lang="sh" code={`export CUSP_API_KEY=${created.key}`} secret={created.key} />
                <div>
                  <MiniButton onClick={() => setCreated(null)}>I have stored it</MiniButton>
                </div>
              </div>
            ) : null}
          </Panel>
      </section>

      <section className={pages.section}>
        <Panel title="Your keys" flush>
          {keys.error ? (
            <div style={{ padding: 16 }}>
              <ErrorNote error={keys.error} onRetry={keys.reload} />
            </div>
          ) : !keys.data ? (
            <div style={{ padding: 16, display: "grid", gap: 10 }}>
              <Skeleton h={18} />
              <Skeleton h={18} />
            </div>
          ) : active.length + revoked.length === 0 ? (
            <div style={{ padding: 16 }}>
              <Empty title="No keys yet">Create one above. The playground signs in with your wallet and needs no key.</Empty>
            </div>
          ) : (
            <div className={ui.tableWrap}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Key</th>
                    <th>Created</th>
                    <th>Last used</th>
                    <th>Status</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {[...active, ...revoked].map((k) => (
                    <tr key={k.prefix}>
                      <td>{k.name}</td>
                      <td className={ui.mono}>{k.prefix}…</td>
                      <td className={ui.muted}>{dateTime(k.created_at)}</td>
                      <td className={ui.muted}>{k.last_used_at ? relTime(k.last_used_at, now) : "No record"}</td>
                      <td>
                        <StatusTag status={k.revoked_at ? "suspended" : "active"} label={k.revoked_at ? "revoked" : "active"} />
                      </td>
                      <td className={ui.num}>
                        {k.revoked_at ? null : (
                          <MiniButton
                            busy={pending === k.prefix}
                            disabled={sample}
                            onClick={async () => {
                              if (!window.confirm(`Revoke ${k.name} (${k.prefix}…)? Apps using it stop working at once.`)) return;
                              if (await run(k.prefix, () => api.revokeKey(session!.token, k.prefix), "Key revoked")) bump();
                            }}
                          >
                            Revoke
                          </MiniButton>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </section>
    </>
  );
}
