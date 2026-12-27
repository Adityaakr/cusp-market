"use client";

/** The model catalogue, with the cheapest live price and the measured first token and speed per model, the models providers publish themselves, and what each verification tier proves. */
import Link from "next/link";
import { useMemo, useState } from "react";
import type { ApiModel, Tier } from "@/lib/cusp/api-types";
import { addr, contextLen, hexShort, ms, perM, speedWords, tps } from "@/lib/cusp/format";
import { TIERS, sortTiers } from "@/lib/cusp/tiers";
import { ModelLabel } from "@/components/ui/MakerLogo";
import { useCopy, useQuery } from "../api";
import { CodeBlock, Empty, ErrorNote, Input, PageHeader, Panel, Segmented, Skeleton, SourceTag, TierTag, ui } from "../ui";
import pages from "../pages.module.css";
import styles from "./Models.module.css";

type Filter = "all" | "live";

export function ModelsView() {
  const models = useQuery((a) => a.models(), []);
  // First token and speed are per endpoint; show the fastest live one of each model.
  const live = (models.data ?? []).filter((m) => !m.cusp.auto && !m.cusp.community && m.cusp.endpoints > 0).map((m) => m.id);
  const speeds = useQuery(
    async (a) => {
      const lists = await Promise.all(live.map((id) => a.endpoints(id).catch(() => null)));
      const out: Record<string, { ttft: number | null; tps: number | null }> = {};
      live.forEach((id, i) => {
        const up = (lists[i]?.data.data ?? []).filter((e) => e.connected);
        const best = up.filter((e) => e.ttft_p50_ms !== null).sort((x, y) => x.ttft_p50_ms! - y.ttft_p50_ms!)[0] ?? up[0];
        out[id] = { ttft: best?.ttft_p50_ms ?? null, tps: best?.tps_p50 ?? null };
      });
      return { data: out, source: a.source };
    },
    [live.join()],
    { enabled: live.length > 0 },
  );
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const found = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (models.data ?? []).filter((m) => !m.cusp.auto && (filter === "all" || m.cusp.endpoints > 0) && (!needle || `${m.id} ${m.name} ${m.owned_by}`.toLowerCase().includes(needle))).sort((a, b) => Number(b.cusp.endpoints > 0) - Number(a.cusp.endpoints > 0));
  }, [models.data, q, filter]);
  const rows = found.filter((m) => !m.cusp.community);

  return (
    <>
      <PageHeader
        eyebrow="network"
        title="Models"
        tag={<SourceTag source={models.source} />}
        description="Open-weight models with every build pinned to a Hugging Face commit. Prices are the lowest live offer, including CUSP's fee and the model developer's share. First token and speed are medians over recent requests to the fastest live endpoint."
      />

      <section className={pages.section}>
        <Panel
          flush
          title={`${rows.length} model${rows.length === 1 ? "" : "s"}`}
          actions={
            <div className={styles.toolbar}>
              <Input placeholder="Search models" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search models" />
              <Segmented
                label="Show"
                value={filter}
                onChange={setFilter}
                options={[
                  { value: "all", label: "All" },
                  { value: "live", label: "Serving now" },
                ]}
              />
            </div>
          }
        >
          {models.error ? (
            <div style={{ padding: 16 }}>
              <ErrorNote error={models.error} onRetry={models.reload} />
            </div>
          ) : models.loading && !models.data ? (
            <div style={{ padding: 16, display: "grid", gap: 10 }}>
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} h={18} />
              ))}
            </div>
          ) : rows.length === 0 ? (
            <div style={{ padding: 16 }}>
              <Empty title={q ? "No model matches" : "No model is serving right now"}>{q ? "Try a family name such as qwen or gpt-oss." : "Every model in the catalogue is listed under All; none has a connected provider at the moment."}</Empty>
            </div>
          ) : (
            <div className={ui.tableWrap}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>Model</th>
                    <th>Licence</th>
                    <th className={ui.num}>Context</th>
                    <th className={ui.num}>Input / 1M</th>
                    <th className={ui.num}>Output / 1M</th>
                    <th className={ui.num}>First token</th>
                    <th className={ui.num}>Speed</th>
                    <th className={ui.num}>Endpoints</th>
                    <th>Tiers</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((m) => (
                    <tr key={m.id}>
                      <td>
                        <Link className={ui.rowLink} href={`/app/models/${m.id}`}>
                          <ModelLabel id={m.id} author={m.owned_by}>
                            <span className={ui.cellStack}>
                              <span>{m.name}</span>
                              <span className={ui.cellSub}>{m.id}</span>
                            </span>
                          </ModelLabel>
                        </Link>
                      </td>
                      <td className={ui.muted}>{m.cusp.licence}</td>
                      <td className={ui.num}>{contextLen(m.context_length)}</td>
                      <td className={ui.num}>{perM(m.cusp.pricing.prompt)}</td>
                      <td className={ui.num}>{perM(m.cusp.pricing.completion)}</td>
                      <td className={ui.num}>{ms(speeds.data?.[m.id]?.ttft)}</td>
                      <td className={ui.num}>{tps(speeds.data?.[m.id]?.tps)}</td>
                      <td className={ui.num}>{m.cusp.endpoints || <span className={ui.muted}>none live</span>}</td>
                      <td>
                        <span className={styles.tiers}>
                          {sortTiers(m.cusp.tiers).map((t) => (
                            <TierTag key={t} tier={t} />
                          ))}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </section>

      {models.data ? <Community rows={found.filter((m) => m.cusp.community)} any={models.data.some((m) => m.cusp.community)} /> : null}

      <TiersExplainer />
    </>
  );
}

/** Models providers publish from their own machines, under their own names (docs/spec.md section 10). */
function Community({ rows, any }: { rows: ApiModel[]; any: boolean }) {
  const copy = useCopy();
  return (
    <section className={pages.section} id="community">
      <Panel
        flush
        title="Community models"
        subtitle="Published by providers from their own machines, and served by them alone. Each provider says what its model is. The fingerprint is the sha256 of the file, and every receipt carries it. Ask for one by its full id."
      >
        {rows.length ? (
          <div className={ui.tableWrap}>
            <table className={ui.table}>
              <thead>
                <tr>
                  <th>Model</th>
                  <th>Published by</th>
                  <th>Speed</th>
                  <th className={ui.num}>Context</th>
                  <th className={ui.num}>In / out per 1M</th>
                  <th>Fingerprint</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((m) => (
                  <tr key={m.id}>
                    <td>
                      <Link className={ui.rowLink} href={`/app/models/${m.id}`}>
                        <ModelLabel id={m.id} author={m.owned_by}>
                          <span className={ui.cellStack}>
                            <span>{m.name}</span>
                            <span className={ui.cellSub}>{m.id}</span>
                          </span>
                        </ModelLabel>
                      </Link>
                    </td>
                    <td>
                      <Link className={ui.rowLink} href={`/app/providers/${m.cusp.creator?.provider}`}>
                        <span className={ui.cellStack}>
                          <span>{m.cusp.creator?.handle}</span>
                          <span className={ui.cellSub}>{addr(m.cusp.creator?.provider, 4)}</span>
                        </span>
                      </Link>
                    </td>
                    <td>
                      <span className={ui.cellStack}>
                        <span>{speedWords(m.cusp.speed)}</span>
                        {m.cusp.speed ? <span className={ui.cellSub}>{m.cusp.speed.source === "live" ? "from recent requests" : "measured on its machine"}</span> : null}
                      </span>
                    </td>
                    <td className={ui.num}>{contextLen(m.context_length)}</td>
                    <td className={ui.num}>{m.cusp.pricing.prompt ? `${perM(m.cusp.pricing.prompt)} / ${perM(m.cusp.pricing.completion)}` : "—"}</td>
                    <td className={ui.mono} title={m.cusp.fingerprint}>
                      {hexShort(m.cusp.fingerprint)}
                    </td>
                    <td className={m.cusp.endpoints ? undefined : ui.muted}>{m.cusp.endpoints ? "Online" : "Offline"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : any ? (
          <div style={{ padding: 16 }}>
            <Empty title="No community model matches" />
          </div>
        ) : null}
        <div className={styles.publish}>
          <p>
            <b>{any ? "Publish yours." : "Be the first to publish one."}</b> Any chat model that runs on your computer can be served, however slowly: name its file, or its name in Ollama or LM Studio.
          </p>
          <CodeBlock code="cusp-node models publish ~/models/my-model.gguf" label="shell" onCopy={(c) => copy(c, "Command copied")} />
          <Link className={ui.linkish} href="/app/provider">
            Set up a node first
          </Link>
        </div>
      </Panel>
    </section>
  );
}

/** docs/spec.md section 6, one card per tier, each with what it does not prove. */
export function TiersExplainer() {
  return (
    <section className={pages.section} id="tiers">
      <Panel title="What each tier proves" subtitle="Every answer is signed. Some are checked further. No tier is a promise beyond its own line.">
        <div className={styles.tierGrid}>
          {TIERS.map((t) => (
            <article key={t.tier} id={`tier-${t.tier}`} className={styles.tierCard}>
              <div className={styles.tierHead}>
                <TierTag tier={t.tier as Tier} link={false} />
                <span className={styles.tierApplies}>{t.appliesTo}</span>
              </div>
              <p className={styles.tierProves}>{t.proves}</p>
              <p className={styles.tierNot}>
                <span>Does not prove:</span> {t.doesNotProve}
              </p>
            </article>
          ))}
        </div>
      </Panel>
    </section>
  );
}
