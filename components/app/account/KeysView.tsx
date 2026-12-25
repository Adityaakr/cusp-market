"use client";

/** API keys: create one (shown once, copy it) with its own spending rules, use it in the language you work in, see what
 *  each spent and when it was last used, change its rules, revoke. How to use a key and the limits show signed out too. */
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { RulesEditor } from "@/components/developers/RulesEditor";
import type { ApiKeyRow, ApiModel, ApiNewKey } from "@/lib/cusp/api-types";
import { BUILD_API_URL } from "@/lib/cusp/config";
import { dateTime, microUsdc, agoTime } from "@/lib/cusp/format";
import { draftOf, NO_RULES, readDraft, rulesFromHash, rulesText, setRules, type RulesDraft } from "@/lib/cusp/key-rules";
import { CodePanel } from "../agents/CodePanel";
import { useAction, useApi, useCopy, useNow, useQuery } from "../api";
import { ModelSnippets } from "../overview/Snippets";
import { SignInGate } from "../SignInGate";
import { ActionButton, Empty, ErrorNote, Field, Input, KV, MiniButton, MiniLink, PageHeader, Panel, Skeleton, SourceTag, ui } from "../ui";
import pages from "../pages.module.css";
import styles from "./Account.module.css";
import { KeyReveal } from "./KeyReveal";

/** A failed read of the models is null; the forms then say so. */
const nameIn = (models: ApiModel[] | null) => (id: string) => models?.find((m) => m.id === id)?.name ?? id;

export function KeysView() {
  const { api } = useApi();
  const [created, setCreated] = useState<ApiNewKey | null>(null);
  const catalogue = useQuery((a) => a.models(), []);
  const models = catalogue.data ?? null;
  return (
    <>
      <PageHeader
        eyebrow="developer"
        title="API keys"
        tag={<SourceTag source={api.source} />}
        description="Use a key as the Bearer token with the SDK or agent you already use: drop-in, change the base URL. Requests are billed to your credits. Give each app or agent its own key, with its own spending rules."
      />
      <SignInGate title="Sign in to manage keys" body="Keys belong to your account. Sign in with your wallet to create and revoke them.">
        <KeysBody models={models} created={created} onCreated={setCreated} />
      </SignInGate>
      <UseAKey models={models} created={created} />
    </>
  );
}

/** Public: what to do with a key, and what it is held to. */
function UseAKey({ models, created }: { models: ApiModel[] | null; created: ApiNewKey | null }) {
  const { api } = useApi();
  return (
    <section className={pages.section}>
      <div className={pages.twoColWide}>
        <Panel title="Use a key" subtitle="Pick a model, then run one of these with your key in CUSP_API_KEY.">
          {created ? (
            <div className={styles.exportLine}>
              <p className={pages.fine}>Set your new key in this terminal first:</p>
              <CodePanel kind="terminal" label="terminal" lang="sh" code={`export CUSP_API_KEY=${created.key}`} secret={created.key} />
            </div>
          ) : null}
          <ModelSnippets models={models} input={{ baseUrl: api.baseUrl ?? BUILD_API_URL, prompt: "Say hello in five words." }} />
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
            A key&apos;s own rules apply on top. Requests also stop when credits run out. No account? An agent can <Link className={ui.linkish} href="/docs/x402">pay per request</Link> instead.
          </p>
        </Panel>
      </div>
    </section>
  );
}

function KeysBody({ models, created, onCreated }: { models: ApiModel[] | null; created: ApiNewKey | null; onCreated: (k: ApiNewKey | null) => void }) {
  const { api, session, bump } = useApi();
  const keys = useQuery((a) => a.keys(session?.token ?? null), [session?.token]);
  const { run, pending } = useAction();
  const [name, setName] = useState("");
  const [draft, setDraft] = useState<RulesDraft>(NO_RULES);
  const [open, setOpen] = useState(false);
  const sample = api.source === "sample";
  const { rules, errors } = readDraft(draft);
  const bad = Object.keys(errors).length > 0;
  const summary = rulesText(rules, nameIn(models));

  // The builder on /agents links here with its rules filled in.
  useEffect(() => {
    const linked = rulesFromHash(window.location.hash);
    if (!linked) return;
    setDraft(linked);
    setOpen(true);
  }, []);

  async function create(e: FormEvent) {
    e.preventDefault();
    if (bad) return setOpen(true);
    const k = await run("create", () => api.createKey(session!.token, name.trim() || "default", setRules(rules)), "Key created. Copy it now: it is not shown again.");
    if (k) {
      onCreated(k);
      setName("");
      setDraft(NO_RULES);
      setOpen(false);
      bump();
    }
  }

  return (
    <>
      <section className={pages.section}>
        <Panel title="Create a key">
          <form className={pages.form} onSubmit={create}>
            <Field label="Name" htmlFor="key-name" hint="So you can tell keys apart, such as the app or agent that uses it.">
              <Input id="key-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="my-agent" maxLength={64} disabled={sample} />
            </Field>
            <details className={styles.rulesFold} open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
              <summary>
                Spending rules <span className={styles.rulesHint}>{summary.length ? summary.join(", ") : "optional: a cap, models, a maximum price, a backup"}</span>
              </summary>
              <div className={styles.editBox}>
                <RulesEditor draft={draft} errors={errors} models={models} onChange={setDraft} />
              </div>
            </details>
            <div>
              <ActionButton type="submit" busy={pending === "create"} disabled={sample || bad}>
                Create key
              </ActionButton>
            </div>
            {sample ? <p className={pages.fine}>Sample data: connect a gateway in Settings to create real keys.</p> : null}
          </form>
          {created ? <KeyReveal key={created.prefix} created={created} onDone={() => onCreated(null)} /> : null}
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
          ) : (
            <KeyTable keys={keys.data} models={models} sample={sample} onRevoked={(prefix) => created?.prefix === prefix && onCreated(null)} />
          )}
        </Panel>
      </section>
    </>
  );
}

const PREFIX_TIP = "The start of the key, to tell keys apart. The full key was shown once, when it was made: CUSP keeps only a hash of it.";

function KeyTable({ keys, models, sample, onRevoked }: { keys: ApiKeyRow[]; models: ApiModel[] | null; sample: boolean; onRevoked: (prefix: string) => void }) {
  const { api, session, bump } = useApi();
  const { run, pending } = useAction();
  const copy = useCopy();
  const now = useNow(60_000);
  /** Revoked here a moment ago: gone from the list before the gateway answers, back if it refuses. */
  const [gone, setGone] = useState<string[]>([]);
  const [showRevoked, setShowRevoked] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const isRevoked = (k: ApiKeyRow) => !!k.revoked_at || gone.includes(k.prefix);
  const active = keys.filter((k) => !isRevoked(k));
  const revoked = keys.filter(isRevoked);
  const edited = active.find((k) => k.prefix === editing);

  async function revoke(k: ApiKeyRow) {
    if (!window.confirm(`Revoke ${k.name} (${k.prefix}…)? Apps using it stop working at once.`)) return;
    setGone((g) => [...g, k.prefix]);
    const ok = await run(k.prefix, () => api.revokeKey(session!.token, k.prefix).then(() => true), "Key revoked");
    if (ok) {
      onRevoked(k.prefix);
      bump();
    } else setGone((g) => g.filter((p) => p !== k.prefix));
  }

  return (
    <>
      {edited ? <EditRules key={edited.prefix} row={edited} models={models} onClose={() => setEditing(null)} /> : null}
      {active.length === 0 && !showRevoked ? (
        <div style={{ padding: 16 }}>
          <Empty title={revoked.length ? "No active keys" : "No keys yet"}>Create one above. The playground signs in with your wallet and needs no key.</Empty>
        </div>
      ) : (
        <div className={ui.tableWrap}>
          <table className={ui.table}>
            <thead>
              <tr>
                <th>Name</th>
                <th>Key</th>
                <th>Rules</th>
                <th>Spent</th>
                <th>Last used</th>
                <th>Created</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {(showRevoked ? [...active, ...revoked] : active).map((k) => {
                const words = rulesText(k, nameIn(models));
                const off = isRevoked(k);
                return (
                  <tr key={k.prefix}>
                    <td className={off ? ui.muted : undefined}>{k.name}</td>
                    <td>
                      <span className={styles.keyId}>
                        <span className={ui.mono} title={PREFIX_TIP}>
                          {k.prefix}…
                        </span>
                        {off ? null : (
                          <MiniButton title={PREFIX_TIP} onClick={() => copy(k.prefix, "Key prefix copied. The full key is shown only once, when it is made.")}>
                            Copy
                          </MiniButton>
                        )}
                      </span>
                    </td>
                    <td>
                      <span className={styles.rulesCell}>{words.length ? words.map((w) => <span key={w}>{w}</span>) : <span className={ui.muted}>none</span>}</span>
                    </td>
                    <td>
                      {k.spent_total_micro === undefined || off ? (
                        <span className={ui.muted}>—</span>
                      ) : (
                        <span className={ui.cellStack}>
                          <span>{microUsdc(k.spent_today_micro)} today</span>
                          <span className={ui.cellSub}>{microUsdc(k.spent_total_micro)} in total</span>
                        </span>
                      )}
                    </td>
                    <td className={ui.muted}>{k.last_used_at ? agoTime(k.last_used_at, now) : "No record"}</td>
                    <td className={ui.muted}>{dateTime(k.created_at)}</td>
                    <td className={styles.actions}>
                      {off ? (
                        <span className={ui.muted}>revoked</span>
                      ) : (
                        <span className={pages.actionsCell}>
                          <MiniButton disabled={sample} onClick={() => setEditing(editing === k.prefix ? null : k.prefix)}>
                            Edit rules
                          </MiniButton>
                          <MiniButton busy={pending === k.prefix} disabled={sample} onClick={() => void revoke(k)}>
                            Revoke
                          </MiniButton>
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {revoked.length ? (
        <div className={styles.revokedToggle}>
          <MiniButton onClick={() => setShowRevoked((s) => !s)}>{showRevoked ? "Hide revoked" : `Show revoked (${revoked.length})`}</MiniButton>
        </div>
      ) : null}
    </>
  );
}

function EditRules({ row, models, onClose }: { row: ApiKeyRow; models: ApiModel[] | null; onClose: () => void }) {
  const { api, session, bump } = useApi();
  const { run, pending } = useAction();
  const [draft, setDraft] = useState(() => draftOf(row));
  const { rules, errors } = readDraft(draft);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (await run("save", () => api.updateKey(session!.token, row.prefix, rules), "Rules saved. They apply within 30 seconds.")) {
      bump();
      onClose();
    }
  }

  return (
    <form className={styles.editPanel} onSubmit={save} aria-label={`Rules of ${row.name}`}>
      <div className={styles.editBox}>
        <p className={styles.revealName}>
          Rules of {row.name} <span className={styles.rulesHint}>{row.prefix}…</span>
        </p>
        <RulesEditor draft={draft} errors={errors} models={models} onChange={setDraft} />
        <div className={styles.editActions}>
          <MiniButton type="submit" solid busy={pending === "save"} disabled={Object.keys(errors).length > 0}>
            Save rules
          </MiniButton>
          <MiniButton onClick={onClose}>Cancel</MiniButton>
        </div>
      </div>
    </form>
  );
}
