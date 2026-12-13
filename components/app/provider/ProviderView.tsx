"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/Badge";
import type { Block, Provider } from "@/lib/cusp";
import { month, num, pct, price, relTime, tokens, usd } from "@/lib/cusp/format";
import { MILLION, PENALTY_RATE, round6, saleBreakdown, slashingExposure, valueOf } from "@/lib/cusp/math";
import { MODELS, modelInfo } from "@/lib/cusp/models";
import { addMonths, ymOf } from "@/lib/cusp/seed";
import { SignInGate } from "../SignInGate";
import { useAction, useCusp, useCuspQuery, useNow, useSigner } from "../cusp";
import { ActionButton, BlockStatusTag, Consequences, Empty, Field, Input, KV, Meter, MiniButton, MiniLink, Note, PageHeader, Panel, Rise, Select, Stat, StatGrid, cx, ui } from "../ui";
import pages from "../pages.module.css";
import styles from "./Provider.module.css";

export function ProviderView() {
  return (
    <>
      <PageHeader
        eyebrow="provider"
        title="Sell capacity before you serve it"
        description="Register an endpoint and post a USDC bond. List blocks of inference; a sealed auction sets the price, 30% of the proceeds arrive at sale, and the rest releases as you deliver. Missed delivery is refunded and penalised from the bond."
      />
      <SignInGate title="Sign in to run a provider" body="The provider account, bond and payouts belong to the account you sign in with. Providers usually use a Solana wallet, ideally a multisig.">
        <Console />
      </SignInGate>
    </>
  );
}

function Console() {
  const signer = useSigner()!;
  const provider = useCuspQuery((c) => c.getProviderByOwner(signer.publicKey), [signer.publicKey]);
  if (provider.loading && provider.data === undefined) return null;
  return provider.data ? <Dashboard provider={provider.data} /> : <Register />;
}

function Register() {
  const { client } = useCusp();
  const signer = useSigner()!;
  const { run, pending } = useAction();
  const balance = useCuspQuery((c) => c.getUsdcBalance(signer.publicKey), [signer.publicKey]);
  const [name, setName] = useState("");
  const [endpoint, setEndpoint] = useState("https://");
  const [models, setModels] = useState<string[]>([MODELS[0].name]);
  const [attestation, setAttestation] = useState(false);
  const [bond, setBond] = useState("200");
  const bondN = Number(bond);
  const toggle = (m: string) => setModels((ms) => (ms.includes(m) ? ms.filter((x) => x !== m) : [...ms, m]));
  const capacity = bondN > 0 ? bondN / 0.2 : 0;

  return (
    <div className={pages.twoCol}>
      <Rise>
        <Panel title="Register a provider" subtitle="One provider per account. Logging for your CUSP Score starts now and cannot be backdated.">
          <form
            className={pages.form}
            onSubmit={(e) => {
              e.preventDefault();
              if (client) run("register", () => client.registerProvider(signer, { name, endpoint, models, bond: bondN, attestation }), (p) => `${p.name} registered`);
            }}
          >
            <div className={pages.row}>
              <Field label="Name">
                <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Your GPU operation" aria-label="Provider name" />
              </Field>
              <Field label="Endpoint" hint="OpenAI-compatible base URL the gateway forwards to">
                <Input value={endpoint} onChange={(e) => setEndpoint(e.target.value)} aria-label="Endpoint URL" />
              </Field>
            </div>
            {client?.mode === "local" ? (
            <Field label="Models you serve" hint="Each model's reference weights digest is registered with it, for spot checks.">
              <div className={pages.chips}>
                {MODELS.map((m) => (
                  <button key={m.name} type="button" className={cx(pages.chip, models.includes(m.name) && pages.chipOn)} onClick={() => toggle(m.name)} aria-pressed={models.includes(m.name)}>
                    <span className={pages.dot} style={{ background: m.color }} />
                    {m.name}
                  </button>
                ))}
              </div>
            </Field>
            ) : null}
            {client?.mode === "local" ? (
              <label className={pages.toggle}>
                <input type="checkbox" checked={attestation} onChange={(e) => setAttestation(e.target.checked)} />
                I can return hardware attestation (TEE quotes) with responses. Shown as self-reported until CUSP verifies quotes.
              </label>
            ) : (
              <Note>
                On chain your account key is also the receipt key: a provider node signing receipts with this key serves the blocks you list. You pick the model per
                block.
              </Note>
            )}
            <Field label="Bond" hint={balance.data != null ? `Balance: ${usd(balance.data)}` : undefined}>
              <Input inputMode="decimal" value={bond} onChange={(e) => setBond(e.target.value)} suffix="USDC" aria-label="Bond in USDC" />
            </Field>
            <ActionButton type="submit" full busy={pending === "register"} disabled={!name.trim() || (client?.mode === "local" && models.length === 0) || !(bondN > 0)}>
              {bondN > 0 ? `Post ${usd(bondN)} bond and register` : "Enter a bond"}
            </ActionButton>
          </form>
        </Panel>
      </Rise>
      <Rise i={1}>
        <Panel title="What the bond does">
          <KV
            rows={[
              ["Bond posted", usd(bondN || 0)],
              ["Backs blocks selling up to", usd(capacity)],
              ["Locked per block", "20% of proceeds"],
            ]}
          />
          <Note tone="warn">
            Miss tokens and buyers are refunded at the clearing price, plus {pct(PENALTY_RATE, 0)} of that refund from your bond.
          </Note>
          <p className={pages.fine} style={{ marginTop: 16 }}>
            The bond is what makes non-delivery cost more than delivery. Output tests alone are unreliable, so the bond carries the weight; attestation, where you
            offer it, is shown on every receipt.
          </p>
        </Panel>
      </Rise>
    </div>
  );
}

function Dashboard({ provider: p }: { provider: Provider }) {
  const now = useNow(1000);
  const blocks = useCuspQuery((c) => c.listBlocks({ providerId: p.id }), [p.id]);
  const receipts = useCuspQuery((c) => c.listReceipts({ providerId: p.id, limit: 10 }), [p.id]);
  const balance = useCuspQuery((c) => c.getUsdcBalance(p.owner), [p.owner]);
  const bs = (blocks.data ?? []).sort((a, b) => b.createdAt - a.createdAt);
  const advances = bs.reduce((s, b) => s + b.ledger.advancePaid, 0);
  const released = bs.reduce((s, b) => s + b.ledger.escrowReleased - b.ledger.feesPaid, 0);
  const pendingEscrow = bs.filter((b) => b.status === "delivering").reduce((s, b) => s + b.ledger.escrowHeld - b.ledger.escrowReleased, 0);
  const live = bs.filter((b) => b.status === "delivering" && b.clearingPrice != null);
  const exposure = live.reduce((s, b) => s + slashingExposure(b.sold, b.delivered, b.clearingPrice!, b.ledger.bondLocked).penalty, 0);
  const free = round6(p.bond - p.bondLocked);

  return (
    <>
      <div className={styles.identity}>
        <span className={styles.idName}>{p.name}</span>
        <span className={cx(ui.mono, ui.muted)}>{p.endpoint}</span>
        <span className={pages.chips}>
          {p.models.map((m) => (
            <Badge key={m} variant="outline" icon={<span className={pages.dot} style={{ background: modelInfo(m).color }} />}>
              {m}
            </Badge>
          ))}
          {p.attestation ? (
            <Badge variant="tag" tone="yellow" mono>
              TEE declared
            </Badge>
          ) : null}
        </span>
        <Link className={ui.linkish} href={`/app/providers/${p.id}`}>
          View your trust page →
        </Link>
      </div>
      <StatGrid cols={5}>
        <Stat label="Bond" value={p.bond} format={usd} hint={`${usd(p.bondLocked)} locked · ${usd(free)} free`} />
        <Stat label="Advances received" value={advances} format={usd} hint="30% at each sale" />
        <Stat label="Escrow released" value={released} format={usd} hint="net of the 5% fee" />
        <Stat label="Pending in escrow" value={pendingEscrow} format={usd} hint="releases as you deliver" />
        <Stat label="Slashing exposure" value={exposure} format={usd} hint="if every window closed now" />
      </StatGrid>

      <div className={pages.twoCol}>
        <div className={pages.col}>
          <Rise>
            <Panel title="Your blocks" subtitle="Auctions, deliveries and settlement for every block you listed." flush>
              {bs.length === 0 ? (
                <Empty title="No blocks yet">List your first block on the right. It goes straight to a sealed auction.</Empty>
              ) : (
                <div className={ui.tableWrap}>
                  <table className={ui.table}>
                    <thead>
                      <tr>
                        <th>Block</th>
                        <th>Status</th>
                        <th className={ui.num}>Clearing</th>
                        <th className={ui.num}>Advance</th>
                        <th style={{ minWidth: 140 }}>Delivered</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {bs.map((b) => (
                        <tr key={b.id}>
                          <td>
                            <div className={ui.cellStack}>
                              <Link className={cx(ui.mono, ui.strong)} href={`/app/blocks/${b.id}`}>
                                {b.mint}
                              </Link>
                              <span className={ui.cellSub}>
                                {tokens(b.quantity)} {b.model} · {month(b.deliveryMonth)}
                              </span>
                            </div>
                          </td>
                          <td>
                            <BlockStatusTag status={b.status} upcoming={b.status === "delivering" && now < b.windowStartsAt} />
                          </td>
                          <td className={ui.num}>{price(b.clearingPrice)}</td>
                          <td className={ui.num}>{b.ledger.advancePaid ? usd(b.ledger.advancePaid) : "—"}</td>
                          <td>
                            {b.sold ? (
                              <div className={styles.meterCell}>
                                <Meter value={b.delivered} max={b.sold} tone={b.status === "settled" && b.delivered < b.sold ? "red" : "blue"} label="Delivered" />
                                <span className={cx(ui.mono, ui.muted)}>{pct(b.delivered / b.sold, 0)}</span>
                              </div>
                            ) : (
                              <span className={ui.muted}>—</span>
                            )}
                          </td>
                          <td>
                            <MiniLink href={`/app/blocks/${b.id}`}>Open</MiniLink>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          </Rise>
          <Rise>
            <SlashingPanel blocks={live} now={now} bond={p.bondLocked} />
          </Rise>
          <Rise>
            <Panel title="Recent deliveries" subtitle="Receipts from buyers redeeming your claims through the gateway." flush>
              {(receipts.data ?? []).length === 0 ? (
                <Empty title="No gateway receipts yet">Receipts appear as buyers redeem your claims.</Empty>
              ) : (
                <div className={ui.tableWrap}>
                  <table className={ui.table}>
                    <thead>
                      <tr>
                        <th>Receipt</th>
                        <th className={ui.num}>Tokens</th>
                        <th className={ui.num}>Latency</th>
                        <th className={ui.num}>Released</th>
                        <th>When</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(receipts.data ?? []).map((r) => (
                        <tr key={r.id}>
                          <td className={ui.mono}>{r.id}</td>
                          <td className={ui.num}>{r.totalTokens.toLocaleString("en-US")}</td>
                          <td className={ui.num}>{r.latencyMs} ms</td>
                          <td className={ui.num}>{usd(r.released)}</td>
                          <td className={ui.muted}>{relTime(r.at, now)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          </Rise>
        </div>
        <aside className={pages.col}>
          <ListBlockForm provider={p} free={free} />
          <AddBond provider={p} wallet={balance.data} />
        </aside>
      </div>
    </>
  );
}

function SlashingPanel({ blocks, now, bond }: { blocks: Block[]; now: number; bond: number }) {
  const active = blocks.filter((b) => now >= b.windowStartsAt);
  return (
    <Panel title="Slashing risk" subtitle="Tokens still owed in open windows, the pace needed to deliver them, and the penalty if the window closed now.">
      {active.length === 0 ? (
        <p className={cx("t-body-14", ui.muted)}>No open delivery windows.</p>
      ) : (
        <div className={styles.risk}>
          {active.map((b) => {
            const ex = slashingExposure(b.sold, b.delivered, b.clearingPrice!, b.ledger.bondLocked);
            const minutesLeft = Math.max(1, (b.windowEndsAt - now) / 60_000);
            const pace = ex.undelivered / minutesLeft;
            const behind = pace > b.minTpm;
            return (
              <div key={b.id} className={styles.riskRow}>
                <div className={styles.riskHead}>
                  <Link className={cx(ui.mono, ui.strong)} href={`/app/blocks/${b.id}`}>
                    {b.mint}
                  </Link>
                  <Badge variant="tag" tone={behind ? "red" : ex.undelivered === 0 ? "green" : "yellow"} mono>
                    {ex.undelivered === 0 ? "fully delivered" : behind ? "behind pace" : "on pace"}
                  </Badge>
                </div>
                <Meter value={b.delivered} max={b.sold} tone={behind ? "red" : "blue"} label="Delivered" />
                <div className={styles.riskGrid}>
                  <span>
                    <i>owed</i>
                    {tokens(ex.undelivered)}
                  </span>
                  <span>
                    <i>needed pace</i>
                    {num(Math.round(pace))} tok/min
                  </span>
                  <span>
                    <i>committed floor</i>
                    {num(b.minTpm)} tok/min
                  </span>
                  <span>
                    <i>penalty now</i>
                    {usd(ex.penalty)}
                  </span>
                </div>
              </div>
            );
          })}
          <p className={pages.fine}>Bond locked against these windows: {usd(bond)}.</p>
        </div>
      )}
    </Panel>
  );
}

function ListBlockForm({ provider: p, free }: { provider: Provider; free: number }) {
  const { client } = useCusp();
  const signer = useSigner()!;
  const { run, pending } = useAction();
  const now = useNow(60_000);
  const months = Array.from({ length: 6 }, (_, i) => addMonths(ymOf(now), i));
  const chainModels = useCuspQuery(
    async (c) => ("listModelIds" in c ? (c as unknown as { listModelIds(): Promise<string[]> }).listModelIds() : null),
    [],
  );
  const modelOptions = chainModels.data ?? p.models;
  const onChain = client?.mode === "chain";
  const [model, setModel] = useState(p.models[0] ?? "");
  useEffect(() => {
    if (!model && modelOptions[0]) setModel(modelOptions[0]);
  }, [model, modelOptions]);
  const [qty, setQty] = useState("500");
  const [ym, setYm] = useState(months[0]);
  const [tpm, setTpm] = useState("40000");
  const spotDefault = modelInfo(model).spot;
  const [spot, setSpot] = useState(spotDefault.toFixed(3));
  const [reserve, setReserve] = useState((spotDefault * 0.7).toFixed(3));
  const qTokens = Math.round(Number(qty) * MILLION);
  const reserveN = Number(reserve);
  // The program locks bond against the reserve value while bidding; there is no spot price on chain.
  const spotN = onChain ? reserveN : Number(spot);
  const atReserve = saleBreakdown(qTokens || 0, reserveN || 0);
  const atSpot = saleBreakdown(qTokens || 0, spotN || 0);
  const lock = round6(valueOf(qTokens || 0, spotN || 0) * 0.2);
  const ok = qTokens > 0 && reserveN > 0 && spotN > 0 && lock <= free + 1e-9;

  return (
    <Panel
      title="List a block"
      subtitle={onChain ? "Opens a sealed auction on chain: 3 minutes of bidding, then 2 of reveal." : "Opens a sealed auction: 4 minutes of bidding and 2 of reveal in local mode."}
    >
      <form
        className={pages.form}
        onSubmit={(e) => {
          e.preventDefault();
          if (!client || !ok) return;
          run(
            "list",
            () =>
              client.listBlock(signer, {
                providerId: p.id,
                model,
                quantity: qTokens,
                deliveryMonth: ym,
                minTpm: Number(tpm),
                reservePrice: reserveN,
                spotPrice: spotN,
                bondShare: 0.2,
              }),
            (b) => `${b.mint} is open for sealed bids`,
          );
        }}
      >
        <div className={pages.row}>
          <Field label="Model">
            <Select
              value={model}
              onChange={(e) => {
                setModel(e.target.value);
                if (onChain) return;
                const s = modelInfo(e.target.value).spot;
                setSpot(s.toFixed(3));
                setReserve((s * 0.7).toFixed(3));
              }}
              aria-label="Model"
            >
              {modelOptions.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </Select>
          </Field>
          <Field label="Delivery month">
            <Select value={ym} onChange={(e) => setYm(e.target.value)} aria-label="Delivery month">
              {months.map((m) => (
                <option key={m} value={m}>
                  {month(m)}
                  {m === months[0] ? " (now)" : ""}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className={pages.row}>
          <Field label="Quantity">
            <Input inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} suffix="M tok" aria-label="Quantity" />
          </Field>
          <Field label="Throughput floor">
            <Input inputMode="numeric" value={tpm} onChange={(e) => setTpm(e.target.value)} suffix="tok/min" aria-label="Minimum tokens per minute" />
          </Field>
        </div>
        <div className={pages.row}>
          {onChain ? null : (
            <Field label="Your spot price">
              <Input inputMode="decimal" value={spot} onChange={(e) => setSpot(e.target.value)} suffix="$ / 1M" aria-label="Spot price" />
            </Field>
          )}
          <Field label="Reserve">
            <Input inputMode="decimal" value={reserve} onChange={(e) => setReserve(e.target.value)} suffix="$ / 1M" aria-label="Reserve price" />
          </Field>
        </div>
        <div className={pages.preview}>
          <p className={pages.previewTitle}>If the whole block sells</p>
          <Consequences
            rows={[
              ...((onChain
                ? [
                    ["Proceeds at reserve, at least", usd(atReserve.proceeds)],
                    ["Advance at sale (30%)", usd(atReserve.advance)],
                    ["You net on full delivery", usd(atReserve.providerNet)],
                  ]
                : [
                    ["Proceeds", `${usd(atReserve.proceeds)} – ${usd(atSpot.proceeds)}`],
                    ["Advance at sale (30%)", `${usd(atReserve.advance)} – ${usd(atSpot.advance)}`],
                    ["You net on full delivery", `${usd(atReserve.providerNet)} – ${usd(atSpot.providerNet)}`],
                  ]) as [string, string][]),
              ["Bond locked while bidding", usd(lock)],
            ]}
          />
        </div>
        {lock > free + 1e-9 ? <Note tone="warn">Not enough free bond: {usd(free)} free, {usd(lock)} needed. Add bond below.</Note> : null}
        <ActionButton type="submit" full busy={pending === "list"} disabled={!ok}>
          {ok ? `Open the auction for ${tokens(qTokens)} of ${model}` : "Open the auction"}
        </ActionButton>
      </form>
    </Panel>
  );
}

function AddBond({ provider: p, wallet }: { provider: Provider; wallet?: number }) {
  const { client } = useCusp();
  const signer = useSigner()!;
  const { run, pending } = useAction();
  const [amount, setAmount] = useState("100");
  return (
    <Panel title="Add bond" subtitle={wallet != null ? `Balance: ${usd(wallet)}` : undefined}>
      <div className={pages.inlineForm}>
        <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} suffix="USDC" aria-label="Bond to add" />
        <MiniButton solid busy={pending === "bond"} disabled={!(Number(amount) > 0)} onClick={() => client && run("bond", () => client.addBond(signer, p.id, Number(amount)), "Bond added")}>
          {Number(amount) > 0 ? `Add ${usd(Number(amount))}` : "Add"}
        </MiniButton>
      </div>
    </Panel>
  );
}

