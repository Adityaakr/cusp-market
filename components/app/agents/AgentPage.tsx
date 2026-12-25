"use client";

/**
 * A registered buyer agent's public record (/app/agents/<agent key>): its entry on the Solana Agent Registry, the hash
 * of the rules its owner signed with a check anyone can run in their own browser, its budget, what its receipts add up
 * to, and the outcomes CUSP attested.
 */
import Link from "next/link";
import { useState } from "react";
import { CHECK_WORDS, checkOnChain, ONCHAIN_TAG, type ChainCheck } from "@/lib/cusp/agent-onchain";
import { ruleChips } from "@/lib/cusp/agent-rules";
import { ApiError } from "@/lib/cusp/api";
import type { ApiAgentOutcomes, ApiAgentRecord } from "@/lib/cusp/api-types";
import { explorerUrl } from "@/lib/cusp/config";
import { addr, credits, dateTime, num, relTime } from "@/lib/cusp/format";
import { useAction, useCopy, useNow, useQuery } from "../api";
import { Empty, ErrorNote, KV, MiniButton, MiniLink, PageHeader, Panel, Skeleton, SourceTag, Stat, StatGrid, StatusTag, ui } from "../ui";
import pages from "../pages.module.css";
import { useRouteId } from "../useRouteId";
import styles from "./Onchain.module.css";

const usdc = (micro: string) => credits(Number(micro) / 1e6);
const Out = ({ kind, id, children }: { kind: "tx" | "address"; id: string; children: React.ReactNode }) => (
  <a className={ui.linkish} href={explorerUrl(kind, id)} target="_blank" rel="noreferrer">
    {children}
  </a>
);

export function AgentPage() {
  const { id, ready } = useRouteId();
  const q = useQuery((a) => a.agentRecord(id ?? ""), [id], { enabled: !!id, refreshMs: 20_000 });
  const outcomes = useQuery((a) => a.agentOutcomes(id ?? ""), [id], { enabled: !!id });
  const copy = useCopy();
  const back = <MiniLink href="/app/agents">Agents</MiniLink>;

  if (!ready) return <Skeleton h={240} />;
  if (!id) return <Empty title="No agent in this address" action={back} />;
  if (q.error) {
    if (q.error instanceof ApiError && q.error.status === 404)
      return (
        <Empty title="No registered agent with this key" action={back}>
          Only agents their owner registered on Solana have a public page.
        </Empty>
      );
    return <ErrorNote error={q.error} onRetry={q.reload} />;
  }
  if (q.data === null)
    return (
      <Empty title="No agents in sample data" action={back}>
        Connect a gateway in Settings to see a registered agent.
      </Empty>
    );

  const d = q.data;
  const tag = d ? (d.revoked && d.registry.state !== "revoked" ? { status: "unregistered", label: "revoked" } : ONCHAIN_TAG[d.registry.state]) : null;
  const channel = d?.registry.channel;
  return (
    <>
      <PageHeader
        eyebrow="buyer agent"
        title={d ? d.name : <Skeleton w={220} h={32} />}
        tag={<SourceTag source={q.source} />}
        description={
          <span style={{ display: "inline-flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span className={ui.mono}>{addr(id, 6)}</span>
            <MiniButton onClick={() => copy(id, "Agent address copied")}>Copy address</MiniButton>
            {tag ? <StatusTag status={tag.status} label={tag.label} /> : null}
          </span>
        }
        actions={back}
      />

      <section className={pages.section}>
        <StatGrid cols={4}>
          <Stat label="Spent in total" value={d ? usdc(d.spend.total_micro) : null} hint={d ? `${usdc(d.spend.today_micro)} today` : undefined} />
          <Stat label="Receipts" value={d ? num(d.spend.receipts) : null} hint={d ? `They add up to ${usdc(d.spend.receipts_micro)}` : undefined} />
          <Stat label="Budget on chain" value={d ? (channel?.status === "open" ? usdc(channel.deposit_micro) : "None") : null} hint={channel ? (channel.status === "open" ? `${usdc(channel.left_micro)} left` : `The last one held ${usdc(channel.deposit_micro)} and is closed`) : d ? "Pays from its owner's credits" : undefined} />
          <Stat label="Attested outcomes" value={outcomes.data ? num(outcomes.data.count) : outcomes.error ? "—" : null} hint={outcomes.error ? "Solana did not answer" : "Written by CUSP in the registry"} />
        </StatGrid>
      </section>

      <section className={pages.section}>
        <Panel title="On the Solana Agent Registry" subtitle="The owner's wallet registered this agent and signed the hash of its rules. CUSP refuses its requests under any other rules.">
          {d ? <Identity d={d} /> : <Skeleton h={120} />}
        </Panel>
      </section>

      <section className={pages.section}>
        <Panel title="Rules" subtitle="What CUSP checks before every request this agent makes.">
          {!d ? (
            <Skeleton h={40} />
          ) : ruleChips(d.rules).length ? (
            <KV rows={ruleChips(d.rules).map((c) => [c.label, c.names ?? c.value])} />
          ) : (
            <Empty title="No rules">Its owner set no limits beyond the account&apos;s own.</Empty>
          )}
        </Panel>
      </section>

      <section className={pages.section}>
        <Panel title="Latest receipts" subtitle="Each answer this agent paid for, with a signed receipt." flush>
          {d ? <Receipts d={d} /> : <div style={{ padding: 16 }}><Skeleton h={60} /></div>}
        </Panel>
      </section>

      <section className={pages.section}>
        <Panel title="Attested outcomes" subtitle="Feedback CUSP's attestor wrote about this agent in the registry, read from Solana.">
          {outcomes.error ? <ErrorNote error={outcomes.error} onRetry={outcomes.reload} /> : outcomes.data ? <OutcomeList o={outcomes.data} /> : <Skeleton h={40} />}
        </Panel>
      </section>
    </>
  );
}

function Identity({ d }: { d: ApiAgentRecord }) {
  const r = d.registry;
  const { run, pending } = useAction();
  const [check, setCheck] = useState<ChainCheck | null>(null);
  const ok = check && !check.problem;
  return (
    <div className={styles.pane}>
      <KV
        rows={[
          ["Agent", <Out key="a" kind="address" id={d.agent}>{d.agent}</Out>],
          ["Owner", <Out key="o" kind="address" id={d.owner}>{d.owner}</Out>],
          ["Role", d.role],
          ["Registered", r.register_tx ? <Out key="t" kind="tx" id={r.register_tx}>{r.registered_at ? dateTime(r.registered_at) : "View transaction"}</Out> : r.registered_at ? dateTime(r.registered_at) : "—"],
          ["Policy hash signed on chain", r.onchain_policy_hash ?? "—"],
          ...(r.channel ? [["Budget channel", <Out key="c" kind="address" id={r.channel.address}>{r.channel.address}</Out>] as [React.ReactNode, React.ReactNode]] : []),
        ]}
      />
      <div className={styles.block}>
        <div className={styles.actions}>
          <MiniButton solid busy={pending === "check"} onClick={() => void run("check", async () => setCheck(await checkOnChain({ agent: d.agent, owner: d.owner, rules: d.rules })))}>
            Compare with the current rules
          </MiniButton>
          <span className={styles.fine}>Your browser hashes the rules below and reads the signed hash from Solana itself.</span>
        </div>
        {check ? (
          <div className={styles.block} aria-live="polite">
            <p className={styles.text}>
              <b>{ok ? "They match." : "They do not match."}</b> {ok ? "The rules on this page are the ones the owner signed." : CHECK_WORDS[check.problem!]}
            </p>
            <KV
              rows={[
                ["Hash of the rules here", check.hash],
                ["Hash on Solana", check.registration?.policyHash ?? "None"],
              ]}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}

function Receipts({ d }: { d: ApiAgentRecord }) {
  const now = useNow(30_000);
  if (!d.receipts.length)
    return (
      <div style={{ padding: 16 }}>
        <Empty title="No receipts yet">This agent has not paid for an answer.</Empty>
      </div>
    );
  return (
    <div className={ui.fit}>
      <table className={ui.table}>
        <thead>
          <tr>
            <th>Receipt</th>
            <th>Model</th>
            <th>Tier</th>
            <th>Cost</th>
          </tr>
        </thead>
        <tbody>
          {d.receipts.map((r) => (
            <tr key={r.id}>
              <td data-label="Receipt">
                <span className={ui.cellStack}>
                  <Link className={ui.linkish} href={`/app/receipts/${r.id}`}>
                    Receipt
                  </Link>
                  <span className={ui.cellSub}>{relTime(Math.min(r.created_at, now - 1), now)}</span>
                </span>
              </td>
              <td data-label="Model">{r.model}</td>
              <td data-label="Tier">{r.tier ?? "—"}</td>
              <td data-label="Cost">{usdc(r.billed_micro)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function OutcomeList({ o }: { o: ApiAgentOutcomes }) {
  if (!o.outcomes.length) return <Empty title="None yet">CUSP has not written an outcome about this agent{o.others.count ? `. Others left ${num(o.others.count)}, which CUSP did not check` : ""}.</Empty>;
  return (
    <KV
      rows={o.outcomes.map((x) => [
        x.kind,
        <Out key={x.signature} kind="tx" id={x.signature}>
          {(Number(x.value) / 10 ** x.decimals).toString()}
          {x.score === null ? "" : `, score ${x.score}`}
        </Out>,
      ])}
    />
  );
}
