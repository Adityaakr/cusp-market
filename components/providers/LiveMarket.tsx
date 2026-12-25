"use client";

/**
 * The network as it is now, from the gateway: four totals, and (on /providers) every live offer with the provider's
 * own price. A value the gateway does not give shows as "Not available", never a stand-in number.
 */
import Link from "next/link";
import { compact, useGateway } from "@/components/sections/home/useGateway";
import styles from "./LiveMarket.module.css";

export function LiveTotals() {
  const live = useGateway();
  const n = live.network;
  const stats: { label: string; value: string | null }[] = [
    { label: "Providers online now", value: n ? n.providersOnline.toLocaleString("en-US") : null },
    { label: "Providers registered", value: n && n.onChain !== null ? n.onChain.toLocaleString("en-US") : null },
    { label: "Requests served", value: n ? compact(n.requestsServed) : null },
    { label: live.firstToken ? `${live.firstToken.title}, ${live.firstToken.windowShort}` : "Fastest route, median first token", value: live.firstToken ? `${live.firstToken.ms.toLocaleString("en-US")} ms` : null },
  ];
  return (
    <dl className={styles.totals} aria-busy={live.state === "loading"}>
      {stats.map((s) => (
        <div key={s.label}>
          <dt>{s.label}</dt>
          <dd data-quiet={(live.state !== "loading" && s.value === null) || undefined}>{live.state === "loading" ? "–" : (s.value ?? "Not available")}</dd>
        </div>
      ))}
    </dl>
  );
}

export function LiveOffers() {
  const live = useGateway();
  const offers = live.endpoints.filter((e) => e.providerOut !== null && e.connected).sort((a, b) => a.model.localeCompare(b.model) || (a.providerOut ?? 0) - (b.providerOut ?? 0));
  const names = new Map(live.models.map((m) => [m.id, m.name]));
  const open = live.models.filter((m) => !offers.some((o) => o.model === m.id));
  const p = (v: number | null) => (v === null ? "–" : v.toFixed(v < 0.1 ? 3 : 2));
  return (
    <div className={styles.offers}>
      <div className={styles.scroll} tabIndex={0} role="region" aria-label="Live offers">
        <table className={styles.table}>
          <thead>
            <tr>
              <th scope="col">Model</th>
              <th scope="col">Provider</th>
              <th scope="col">Input</th>
              <th scope="col">Output</th>
              <th scope="col">First token</th>
              <th scope="col">Speed</th>
            </tr>
          </thead>
          <tbody>
            {live.state === "loading" ? (
              <tr>
                <td colSpan={6} className={styles.message}>
                  Reading live offers…
                </td>
              </tr>
            ) : live.state === "error" ? (
              <tr>
                <td colSpan={6} className={styles.message}>
                  The gateway did not answer. Reload to try again, or see <Link href="/status">status</Link>.
                </td>
              </tr>
            ) : offers.length === 0 ? (
              <tr>
                <td colSpan={6} className={styles.message}>
                  No provider is online with an offer right now. Yours would be the only one.
                </td>
              </tr>
            ) : (
              offers.map((o) => (
                <tr key={o.model + o.node}>
                  <th scope="row">{names.get(o.model) ?? o.model}</th>
                  <td>
                    <Link href={`/app/providers/${o.provider}`}>{o.name}</Link>
                  </td>
                  <td>{p(o.providerIn)}</td>
                  <td>{p(o.providerOut)}</td>
                  <td>{o.ttftMs === null ? "–" : `${o.ttftMs} ms`}</td>
                  <td>{o.tps === null ? "–" : `${Math.round(o.tps)} tok/s`}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <p className={styles.foot}>
        Provider prices in USDC per 1M tokens, read from the gateway when you opened this page.
        {live.state === "ready" && open.length ? ` No one offers ${open.map((m) => m.name).join(" or ")} right now.` : ""}
      </p>
    </div>
  );
}
