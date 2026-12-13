"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { num, pct, tokens, usd } from "@/lib/cusp/format";
import { modelInfo } from "@/lib/cusp/models";
import { useCusp, useCuspQuery } from "../cusp";
import { Meter, Note, PageHeader, Panel, Rise, Stat, StatGrid, cx, ui } from "../ui";
import pages from "../pages.module.css";
import styles from "./Developers.module.css";

export function DevelopersView() {
  const { client } = useCusp();
  if (client?.mode === "chain") return <ChainDevelopers />;
  return <LocalDevelopers />;
}

/** Chain mode: the program routes a share of every fee on a model to its developer wallet. */
function ChainDevelopers() {
  const usage = useCuspQuery((c) => c.listModelUsage(), []);
  const rows = usage.data ?? [];
  const totalRedeemed = rows.reduce((s, r) => s + r.tokensRedeemed, 0);
  const totalEarned = rows.reduce((s, r) => s + (r.devEarned ?? 0), 0);
  return (
    <>
      <PageHeader
        eyebrow="model developers"
        tag={
          <Badge variant="outline" mono>
            on chain
          </Badge>
        }
        title="Usage that can fund the next open model"
        description="Every model is registered with its reference weights, a developer wallet and a share of fees. That share of every primary and resale fee on the model goes to the developer's USDC account, and every receipt names the model that served it."
      />

      <div className={pages.section}>
        <StatGrid cols={4}>
          <Stat label="Models registered" value={rows.length} format={(n) => Math.round(n).toString()} hint="open-weight" />
          <Stat label="Tokens redeemed" value={totalRedeemed} format={(n) => tokens(Math.round(n))} hint="from delivery receipts" />
          <Stat label="Requests" value={rows.reduce((s, r) => s + r.requests, 0)} format={(n) => num(Math.round(n))} hint="metered by receipts" />
          <Stat label="Paid to developers" value={totalEarned} format={usd} hint="their share of CUSP fees" />
        </StatGrid>
      </div>

      <Rise className={pages.section}>
        <Panel title="Developer funding by model" subtitle="Read from the model registry: each model's developer wallet, its fee share and what it has earned so far." flush>
          <div className={ui.tableWrap}>
            <table className={ui.table}>
              <thead>
                <tr>
                  <th>Model</th>
                  <th>Developer wallet</th>
                  <th className={ui.num}>Fee share</th>
                  <th className={ui.num}>Earned</th>
                  <th className={ui.num}>Redeemed</th>
                  <th style={{ minWidth: 140 }}>Share of usage</th>
                  <th className={ui.num}>Providers</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.model}>
                    <td>
                      <span className={styles.model}>
                        <span className={styles.dot} style={{ background: modelInfo(r.model).color }} />
                        {r.model}
                      </span>
                    </td>
                    <td className={cx(ui.mono, ui.muted)} title={r.developerAddress}>
                      {r.developer}
                    </td>
                    <td className={ui.num}>{r.devShareBps != null ? pct(r.devShareBps / 10_000, 0) : "—"}</td>
                    <td className={ui.num}>{usd(r.devEarned ?? 0)}</td>
                    <td className={ui.num}>{tokens(r.tokensRedeemed)}</td>
                    <td>
                      <div className={styles.shareCell}>
                        <Meter value={r.tokensRedeemed} max={totalRedeemed || 1} tone="blue" label="Share of usage" />
                        <span className={cx(ui.mono, ui.muted)}>{pct(totalRedeemed ? r.tokensRedeemed / totalRedeemed : 0, 0)}</span>
                      </div>
                    </td>
                    <td className={ui.num}>{r.providers}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      </Rise>
      <p className={pages.fine} style={{ marginTop: 16 }}>
        From the Solana Foundation&apos;s request for an open inference marketplace: usage could give open-source model developers a route to funding their next release.
      </p>
    </>
  );
}

function LocalDevelopers() {
  const usage = useCuspQuery((c) => c.listModelUsage(), []);
  const blocks = useCuspQuery((c) => c.listBlocks(), []);
  const fills = useCuspQuery((c) => c.listFills(), []);
  const [share, setShare] = useState(10);
  const rows = usage.data ?? [];
  const totalRedeemed = rows.reduce((s, r) => s + r.tokensRedeemed, 0);
  const blockModel = new Map((blocks.data ?? []).map((b) => [b.id, b.model]));
  const feesByModel = new Map<string, number>();
  for (const b of blocks.data ?? []) feesByModel.set(b.model, (feesByModel.get(b.model) ?? 0) + b.ledger.feesPaid);
  for (const f of fills.data ?? []) {
    const m = blockModel.get(f.blockId);
    if (m) feesByModel.set(m, (feesByModel.get(m) ?? 0) + f.fee);
  }
  const totalFees = [...feesByModel.values()].reduce((a, b) => a + b, 0);

  return (
    <>
      <PageHeader
        eyebrow="model developers"
        tag={
          <Badge variant="tag" tone="yellow" mono>
            illustration
          </Badge>
        }
        title="Usage that can fund the next open model"
        description="Every receipt names the model that served it and the digest of its reference weights, so usage can be counted per model. Here the split is illustrated; on chain the program pays it."
      />
      <Note tone="warn">
        Local mode simulates the market in this browser, so the funding column here only illustrates the split. In chain mode the CUSP program registers each model
        with a developer wallet and a fee share, and pays that share of every fee on the model.
      </Note>

      <div className={pages.section}>
        <StatGrid cols={4}>
          <Stat label="Models served" value={rows.filter((r) => r.tokensRedeemed > 0).length} format={(n) => Math.round(n).toString()} hint="open-weight" />
          <Stat label="Tokens redeemed" value={totalRedeemed} format={(n) => tokens(Math.round(n))} hint="across all providers" />
          <Stat label="Requests" value={rows.reduce((s, r) => s + r.requests, 0)} format={(n) => num(Math.round(n))} hint="metered by receipts" />
          <Stat label="CUSP fees" value={totalFees} format={usd} hint="primary 5% + resale 1%" />
        </StatGrid>
      </div>

      <div className={pages.twoCol}>
        <Rise>
          <Panel title="Usage by model" subtitle="Counted from delivery receipts, which carry the model and its weights digest." flush>
            <div className={ui.tableWrap}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>Model</th>
                    <th className={ui.num}>Redeemed</th>
                    <th className={styles.wide}>Share</th>
                    <th className={cx(ui.num, styles.wide)}>Requests</th>
                    <th className={ui.num}>Funding at {share}%</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const fees = feesByModel.get(r.model) ?? 0;
                    return (
                      <tr key={r.model}>
                        <td>
                          <div className={ui.cellStack}>
                            <span className={styles.model}>
                              <span className={styles.dot} style={{ background: modelInfo(r.model).color }} />
                              {r.model}
                            </span>
                            <span className={ui.cellSub}>
                              {r.developer} · {r.providers} provider{r.providers === 1 ? "" : "s"}
                            </span>
                          </div>
                        </td>
                        <td className={ui.num}>{tokens(r.tokensRedeemed)}</td>
                        <td className={styles.wide}>
                          <div className={styles.shareCell}>
                            <Meter value={r.tokensRedeemed} max={totalRedeemed || 1} tone="blue" label="Share of usage" />
                            <span className={cx(ui.mono, ui.muted)}>{pct(totalRedeemed ? r.tokensRedeemed / totalRedeemed : 0, 0)}</span>
                          </div>
                        </td>
                        <td className={cx(ui.num, styles.wide)}>{num(r.requests)}</td>
                        <td className={ui.num}>{usd((fees * share) / 100)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Panel>
        </Rise>
        <Rise i={1}>
          <div className={pages.col}>
            <Panel title="Illustration: a developer share" subtitle="If a share of CUSP's fees followed usage to each model's developer.">
              <label className={styles.slider}>
                <span className={styles.sliderHead}>
                  <span className="t-body-14">Share of fees</span>
                  <span className={cx(ui.mono, styles.sliderValue)}>{share}%</span>
                </span>
                <input type="range" min={0} max={25} step={1} value={share} onChange={(e) => setShare(Number(e.target.value))} aria-label="Developer share of fees" />
              </label>
              <p className={pages.fine} style={{ marginTop: 12 }}>
                {usd((totalFees * share) / 100)} of {usd(totalFees)} in fees so far would go to developers, each model's share following the fees its usage paid.
              </p>
            </Panel>
            <Panel title="How it would work">
              <ol className={styles.steps}>
                <li>
                  <b>Register.</b> A model is registered with its reference weights hash, a developer wallet and a share of fees.
                </li>
                <li>
                  <b>Count.</b> Gateway receipts already carry the model digest; usage is summed per digest.
                </li>
                <li>
                  <b>Route.</b> At settlement, a share of fees on that usage pays the developer&apos;s wallet.
                </li>
              </ol>
              <p className={pages.fine} style={{ marginTop: 12 }}>
                From the Solana Foundation&apos;s request for an open inference marketplace: usage could give open-source model developers a route to funding their next
                release.
              </p>
            </Panel>
          </div>
        </Rise>
      </div>
    </>
  );
}
