"use client";

/**
 * The public figures, read from `${apiBase}/v1/stats` in the browser and again every minute. CUSP's own checks and
 * tests stand beside what users did in every figure, never inside it unsaid. When the gateway cannot be reached the page
 * says so and keeps the last answer; nothing is invented.
 */
import { useEffect, useState, type ReactNode } from "react";
import { explorerUrl } from "@/lib/cusp/config";
import { addr, agoTime, dateTime, day as dayLabel, microUsdc, ms, num, pct, tokens } from "@/lib/cusp/format";
import { both, kindWords, MOVED, PAY, RANGES, STATUS_WORDS, WALLET_NAMES, type RangeKey } from "@/lib/cusp/stats";
import type { FeedItem, Latency, Money, PayMode, RangeStats, Split, StatsBody } from "@/lib/cusp/stats-types";
import { apiBase } from "@/lib/site";
import { DailyChart } from "./DailyChart";
import styles from "./StatsBoard.module.css";

const REFRESH_MS = 60_000;
const FEED_FIRST = 10;

function Out({ href, children, title }: { href: string; children: ReactNode; title?: string }) {
  return (
    <a className={styles.link} href={href} target="_blank" rel="noreferrer" title={title}>
      {children}
    </a>
  );
}

/** The share of a figure that is users', as a hairline bar: the split at a glance under the words that say it. */
function SplitBar({ users, cusp }: Split) {
  const all = users + cusp;
  return (
    <span className={styles.splitBar} aria-hidden="true">
      {users > 0 ? <i className={styles.keyUsers} style={{ flexGrow: users / all }} /> : null}
      {cusp > 0 ? <i className={styles.keyCusp} style={{ flexGrow: cusp / all }} /> : null}
    </span>
  );
}

/** A headline total with its split under it. */
function Card({ label, split, format = num, by = "users", value, sub }: { label: string; split?: Split; format?: (n: number) => string; /** Who the first part of the split is. */ by?: string; value?: string; sub?: string }) {
  const [figure, unit] = (value ?? format(both(split!))).split(" ");
  return (
    <div className={styles.card}>
      <dt>{label}</dt>
      <dd className={styles.value}>
        {figure}
        {unit ? <small> {unit}</small> : null}
      </dd>
      <dd className={styles.sub}>
        {split ? <SplitBar users={split.users} cusp={split.cusp} /> : null}
        {split ? (
          <>
            <span>
              {by} {format(split.users).replace(" USDC", "")}
            </span>
            <span>CUSP {format(split.cusp).replace(" USDC", "")}</span>
          </>
        ) : (
          <span>{sub}</span>
        )}
      </dd>
    </div>
  );
}

const micro = (m: Money): Split => ({ users: Number(m.users), cusp: Number(m.cusp) });

function Headline({ s, r }: { s: StatsBody; r: RangeStats }) {
  const g = r.gateway;
  const t = g.latency.first_token;
  return (
    <dl className={styles.cards}>
      <Card label="Requests" split={g.requests} />
      <Card label="Tokens served" split={g.tokens.total} format={tokens} />
      <Card label="Transactions on Solana" split={r.onchain.transactions} />
      <Card label="Moved on Solana" split={micro(r.onchain.moved.total)} format={microUsdc} />
      <Card label="Wallets" split={r.wallets.seen} />
      <Card label="Signed receipts" split={g.receipts_signed} />
      <Card label="Providers online now" split={s.now.providers.online} by="others" />
      <Card label="Median first token" value={ms(t.p50_ms)} sub={t.n ? `over ${num(t.n)} users’ requests` : "no users’ requests timed yet"} />
    </dl>
  );
}

function Section({ id, title, note, children }: { id: string; title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section className={styles.section} aria-labelledby={id}>
      <div className={styles.sectionHead}>
        <h2 id={id}>{title}</h2>
        {note ? <p>{note}</p> : null}
      </div>
      {children}
    </section>
  );
}

function Table({ label, head, rows, empty }: { label: string; head: string[]; rows: { key: string; cells: ReactNode[] }[]; empty: string }) {
  if (!rows.length) return <p className={styles.empty}>{empty}</p>;
  return (
    <div className={styles.scroll} role="region" aria-label={label} tabIndex={0}>
      <table className={styles.table}>
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              {r.cells.map((c, i) => (i ? <td key={i}>{c}</td> : <th key={i} scope="row">{c}</th>))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Facts({ rows }: { rows: [label: string, value: ReactNode][] }) {
  return (
    <dl className={styles.facts}>
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const counts = (s: Split) => [num(s.users), num(s.cusp), num(both(s))];
const sums = (m: Money) => [microUsdc(m.users, { unit: false }), microUsdc(m.cusp, { unit: false }), microUsdc(m.total, { unit: false })];
const speed = (l: Latency) => (l.p50_ms === null ? "—" : l.p95_ms === null ? ms(l.p50_ms) : `${ms(l.p50_ms)} / ${ms(l.p95_ms)}`);

function Daily({ s, r }: { s: StatsBody; r: RangeStats }) {
  const days = s.daily.filter((d) => d.day >= r.from);
  return (
    <Section id="stats-daily" title="Day by day" note="UTC days. Today is still running.">
      <div className={styles.legend}>
        <span>
          <i className={styles.keyUsers} /> Users
        </span>
        <span>
          <i className={styles.keyCusp} /> CUSP’s own checks and tests
        </span>
      </div>
      <div className={styles.charts}>
        <DailyChart title="Requests" days={days.map((d) => ({ day: d.day, value: d.requests }))} />
        <DailyChart title="Tokens" days={days.map((d) => ({ day: d.day, value: d.tokens }))} />
        <DailyChart title="Transactions on Solana" days={days.map((d) => ({ day: d.day, value: d.transactions }))} />
        <DailyChart title="New users’ wallets" single days={days.map((d) => ({ day: d.day, value: { users: d.new_wallets, cusp: 0 } }))} />
      </div>
      <details className={styles.details}>
        <summary>Show the days as a table</summary>
        <Table
          label="Daily figures"
          head={["Day", "Requests, users", "Requests, CUSP", "Tokens, users", "Tokens, CUSP", "Transactions, users", "Transactions, CUSP", "New wallets"]}
          rows={[...days].reverse().map((d) => ({ key: d.day, cells: [dayLabel(d.day), num(d.requests.users), num(d.requests.cusp), num(d.tokens.users), num(d.tokens.cusp), num(d.transactions.users), num(d.transactions.cusp), num(d.new_wallets)] }))}
          empty="No days yet."
        />
      </details>
    </Section>
  );
}

function Usage({ r }: { r: RangeStats }) {
  const g = r.gateway;
  const modes = (Object.keys(PAY) as PayMode[]).map((k) => ({ key: k, cells: [PAY[k], ...counts(g.paid_with[k])] }));
  return (
    <Section id="stats-usage" title="Requests and payments" note="Counted by the gateway. Amounts are USDC.">
      <div className={styles.pair}>
        <Table
          label="Requests"
          head={["Requests", "Users", "CUSP", "Total"]}
          rows={[
            { key: "all", cells: ["Sent", ...counts(g.requests)] },
            { key: "ok", cells: ["Answered", ...counts(g.succeeded)] },
            ...modes.map((m) => ({ ...m, cells: [`Paid with: ${m.cells[0]}`, ...m.cells.slice(1)] })),
            { key: "in", cells: ["Tokens in", ...counts(g.tokens.input)] },
            { key: "out", cells: ["Tokens out", ...counts(g.tokens.output)] },
            { key: "cached", cells: ["Tokens in, from cache", ...counts(g.tokens.cached)] },
          ]}
          empty="No requests in this period."
        />
        <Table
          label="Where the money went"
          head={["USDC", "Users", "CUSP", "Total"]}
          rows={[
            { key: "billed", cells: ["Billed to buyers", ...sums(g.billed)] },
            { key: "prov", cells: ["To providers", ...sums(g.provider_earnings)] },
            { key: "fee", cells: ["CUSP fee", ...sums(g.cusp_fee)] },
            { key: "dev", cells: ["To model developers", ...sums(g.model_developers)] },
            { key: "free", cells: ["Free credits claimed", ...sums(g.free_credits_claimed.micro)] },
          ]}
          empty="Nothing was billed in this period."
        />
      </div>
      <Facts
        rows={[
          ["Users’ requests answered", pct(g.success_rate)],
          ["Wallets that sent a request, users", num(g.buyers.users)],
          ["First token, users", speed(g.latency.first_token)],
          ["Whole answer, users", speed(g.latency.whole_answer)],
          ["First token through the gateway, users", speed(g.latency.end_to_end)],
          ["Keep-warm requests, counted nowhere else", num(g.keep_warm)],
        ]}
      />
    </Section>
  );
}

function OnChain({ s, r }: { s: StatsBody; r: RangeStats }) {
  const o = r.onchain;
  return (
    <Section
      id="stats-chain"
      title="On Solana"
      note={
        <>
          Every finalized transaction of the <Out href={explorerUrl("address", s.program_id)}>CUSP program</Out>
          {s.launch ? (
            <>
              {" "}
              since <Out href={explorerUrl("tx", s.launch.signature)}>its first one on {dayLabel(s.launch.at.slice(0, 10))}</Out>
            </>
          ) : null}
          , with the payments around it.
          {s.chain.unread ? ` ${num(s.chain.unread)} are counted but not opened yet, so their kind is still to come.` : ""}
        </>
      }
    >
      <div className={styles.pair}>
        <Table
          label="USDC moved on Solana"
          head={["USDC moved", "Users", "CUSP", "Total"]}
          rows={[...o.moved.rows.map((m) => ({ key: m.key, cells: [MOVED[m.key], ...sums(m.micro)] })), ...(o.moved.rows.length ? [{ key: "total", cells: ["All of it", ...sums(o.moved.total)].map((c, i) => <strong key={i}>{c}</strong>) }] : [])]}
          empty="No USDC moved in this period."
        />
        <Table label="Transactions by kind" head={["Transactions", "Users", "CUSP", "Total"]} rows={o.by_kind.map((k) => ({ key: k.kind, cells: [kindWords(k.kind), ...counts(k)] }))} empty="No transactions in this period." />
      </div>
      <Facts
        rows={[
          ["Receipt roots anchored", num(o.receipt_roots)],
          ["Receipts under those roots", num(o.receipts_anchored)],
          ["Providers registered", num(both(o.providers_registered))],
          ["Failed transactions", num(o.transactions.failed)],
          ["Staked now", microUsdc(s.now.staked.total)],
          ["Agent keys on chain now", num(s.now.agents_on_chain)],
        ]}
      />
    </Section>
  );
}

function Wallets({ s, r }: { s: StatsBody; r: RangeStats }) {
  const w = r.wallets;
  const most = Math.max(1, ...w.signed_in_with.map((x) => x.wallets));
  const since = s.now.wallet_types_since;
  return (
    <Section id="stats-wallets" title="Users’ wallets" note="CUSP’s own wallets are left out here. Only counts are published, never who they are.">
      <div className={styles.pair}>
        <Facts
          rows={[
            ["Active", num(w.active)],
            ["New", num(w.new)],
            ["Seen before this period", num(w.returning)],
            ["Topped up credits", num(w.deposited)],
            ["Sent a request", num(r.gateway.buyers.users)],
            ["API keys now", num(s.now.api_keys.users)],
          ]}
        />
        <div>
          <h3 className={styles.h3}>Signed in with</h3>
          {w.signed_in_with.length ? (
            <ul className={styles.bars}>
              {w.signed_in_with.map((x) => (
                <li key={x.type}>
                  <span>{WALLET_NAMES[x.type] ?? "Another wallet"}</span>
                  <span className={styles.track}>
                    <i style={{ width: `${(x.wallets / most) * 100}%` }} />
                    <b>{num(x.wallets)}</b>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.empty}>{since ? `No user signed in during this period. Wallet apps are recorded since ${dayLabel(since)}.` : "Recording of wallet apps has just begun. The first sign-in will show here."}</p>
          )}
        </div>
      </div>
    </Section>
  );
}

function Market({ s, r }: { s: StatsBody; r: RangeStats }) {
  const n = s.now;
  // CUSP's own nodes that served nothing are one line, not a row each.
  const idle = r.providers.filter((p) => p.cusp && !p.online && !both(p.requests));
  const shown = r.providers.filter((p) => !idle.includes(p));
  return (
    <Section id="stats-market" title="Models and providers" note="Speeds are the median over users’ requests, with the 95th percentile from 20 requests on.">
      <Facts
        rows={[
          ["Models online now", `${num(n.models_online)} of ${num(n.models_listed)} listed`],
          ["Community models", num(n.community_models)],
          ["Nodes online now", num(n.nodes_online)],
          ["Provider checks run", num(r.verification.audits)],
          ["Admission checks", num(r.verification.admissions)],
          ["Incidents recorded", num(r.verification.incidents)],
        ]}
      />
      <Table
        label="Models"
        head={["Model", "Requests, users", "Requests, CUSP", "Tokens", "First token", "Whole answer", "Billed, USDC"]}
        rows={r.models.map((m) => ({ key: m.model, cells: [<code key="m">{m.model.slice(m.model.indexOf("/") + 1)}</code>, num(m.requests.users), num(m.requests.cusp), tokens(both(m.tokens)), speed(m.first_token), speed(m.whole_answer), microUsdc(m.billed_micro, { unit: false })] }))}
        empty="No requests in this period."
      />
      <Table
        label="Providers"
        head={["Provider", "Status", "Now", "Uptime", "Requests, users", "Requests, CUSP", "First token", "Earned, USDC", "Stake, USDC"]}
        rows={shown.map((p) => ({
          key: p.provider,
          cells: [
            <span key="n" className={styles.stack}>
              <span>{p.name}</span>
              <small>
                <Out href={explorerUrl("address", p.provider)} title={p.provider}>
                  {addr(p.provider)}
                </Out>
                {p.cusp ? " · counted as CUSP’s" : ""}
              </small>
            </span>,
            STATUS_WORDS[p.status] ?? p.status.charAt(0).toUpperCase() + p.status.slice(1),
            <span key="o" className={p.online ? styles.on : styles.off}>
              {p.online ? "Online" : "Offline"}
            </span>,
            p.uptime === null ? "—" : <span key="u" title={`${num(p.uptime_checks)} checks since ${n.uptime_since ? dayLabel(n.uptime_since) : "today"}`}>{pct(p.uptime)}</span>,
            num(p.requests.users),
            num(p.requests.cusp),
            speed(p.first_token),
            microUsdc(p.earned_micro, { unit: false }),
            p.stake_micro === null ? "—" : microUsdc(p.stake_micro, { unit: false }),
          ],
        }))}
        empty="No provider served a request in this period."
      />
      {idle.length ? <p className={styles.empty}>{`${num(idle.length)} more ${idle.length === 1 ? "node" : "nodes"} of CUSP’s own, registered for tests, served nothing in this period.`}</p> : null}
    </Section>
  );
}

function Feed({ items, now }: { items: FeedItem[]; now: number }) {
  const [all, setAll] = useState(false);
  return (
    <Section id="stats-feed" title="Latest transactions" note="Newest first, whichever period is chosen above. Each opens in Solana Explorer.">
      <Table
        label="Latest transactions"
        head={["Transaction", "By", "USDC", "When", "Signature"]}
        rows={(all ? items : items.slice(0, FEED_FIRST)).map((f) => ({
          key: f.signature,
          cells: [
            f.ok ? kindWords(f.kind) : `${kindWords(f.kind)} (failed)`,
            f.cusp ? "CUSP" : f.signer ? <Out href={explorerUrl("address", f.signer)}>{addr(f.signer)}</Out> : "—",
            f.amount_micro === null ? "—" : microUsdc(f.amount_micro, { unit: false }),
            <time key="t" dateTime={new Date(f.at).toISOString()} title={dateTime(f.at)}>
              {agoTime(f.at, now)}
            </time>,
            <Out key="s" href={explorerUrl("tx", f.signature)} title={f.signature}>
              {addr(f.signature)}
            </Out>,
          ],
        }))}
        empty="No transactions yet."
      />
      {items.length > FEED_FIRST ? (
        <button type="button" className={styles.more} onClick={() => setAll((x) => !x)}>
          {all ? "Show fewer" : `Show all ${items.length}`}
        </button>
      ) : null}
    </Section>
  );
}

const NOTE_WORDS: [key: string, title: string][] = [
  ["split", "Users and CUSP"],
  ["requests", "Requests"],
  ["tokens", "Tokens"],
  ["money", "Money"],
  ["latency", "Speed"],
  ["onchain", "On Solana"],
  ["wallets", "Wallets"],
  ["wallet_types", "Signed in with"],
  ["uptime", "Uptime"],
];

export function StatsBoard() {
  const [data, setData] = useState<StatsBody | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [range, setRange] = useState<RangeKey>("all");
  const [now, setNow] = useState(0);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch(`${apiBase}/v1/stats`, { cache: "no-store" });
        const json = (await res.json().catch(() => null)) as (StatsBody & { error?: { message?: string } }) | null;
        if (!res.ok || !json) throw new Error(json?.error?.message ?? `The gateway answered ${res.status}.`);
        if (alive) {
          setData(json);
          setError(null);
        }
      } catch (e) {
        if (alive) setError(e instanceof Error && e.message !== "Failed to fetch" ? e.message : "The gateway cannot be reached.");
      }
      if (alive) setNow(Date.now());
    };
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const r = data?.ranges[range];
  return (
    <div className={styles.board}>
      <div className={styles.bar}>
        <div className={styles.ranges} role="group" aria-label="Period">
          {RANGES.map((x) => (
            <button key={x.key} type="button" aria-pressed={x.key === range} onClick={() => setRange(x.key)}>
              {x.label}
            </button>
          ))}
        </div>
        <p className={styles.fresh} role="status">
          {error ? `${error}${data ? ` These figures are from ${dateTime(Date.parse(data.generated_at))}.` : " Trying again every minute."}` : r && data ? `${dayLabel(r.from)} to ${dayLabel(r.to)} · updated ${agoTime(Date.parse(data.generated_at), now)}` : "Reading the figures…"}
        </p>
      </div>
      {data && r ? (
        <>
          <Headline s={data} r={r} />
          <Daily s={data} r={r} />
          <Usage r={r} />
          <OnChain s={data} r={r} />
          <Wallets s={data} r={r} />
          <Market s={data} r={r} />
          <Feed items={data.feed} now={now} />
          <Section id="stats-how" title="How each figure is counted" note={<>The same figures as JSON: <Out href={`${apiBase}/v1/stats`}>{`${apiBase.replace(/^https?:\/\//, "")}/v1/stats`}</Out></>}>
            <dl className={styles.notes}>
              {NOTE_WORDS.filter(([k]) => data.notes[k]).map(([k, title]) => (
                <div key={k}>
                  <dt>{title}</dt>
                  <dd>{data.notes[k]}</dd>
                </div>
              ))}
            </dl>
          </Section>
        </>
      ) : error ? null : (
        <div className={`${styles.cards} ${styles.waiting}`} aria-hidden="true">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className={styles.card} />
          ))}
        </div>
      )}
    </div>
  );
}
