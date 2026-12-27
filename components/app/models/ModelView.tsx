"use client";

/**
 * One model: its pinned builds, and every provider serving it with the price split (provider, CUSP fee, model
 * developer share, royalty), quantization, context, tier and its coverage, score, uptime, TTFT and throughput. A
 * community model shows its file instead: who published it, its fingerprint and how fast it ran on their machine.
 */
import Link from "next/link";
import { Fragment, useState } from "react";
import { priceSplit } from "@/lib/cusp/api";
import type { ApiEndpoint, ApiModel } from "@/lib/cusp/api-types";
import { BUILD_API_URL } from "@/lib/cusp/config";
import { addr, contextLen, dateTime, gigabytes, hexShort, ms, pct, perM, plainDescription, score, speedWords, tps } from "@/lib/cusp/format";
import { useApi, useCopy, useQuery } from "../api";
import { Snippets } from "../overview/Snippets";
import { CodeBlock, Empty, ErrorNote, KV, MiniLink, PageHeader, Panel, RouteReasonRow, RouteTag, Segmented, Skeleton, SourceTag, TierTag, cx, ui } from "../ui";
import pages from "../pages.module.css";
import { useRouteId } from "../useRouteId";
import { ModelLabel } from "@/components/ui/MakerLogo";
import styles from "./Models.module.css";

function Split({ e }: { e: ApiEndpoint }) {
  if (!e.pricing) return <span className={ui.muted}>No offer</span>;
  const s = priceSplit(e.pricing.completion, e.pricing.provider_completion);
  const w = (x: number) => `${s.total ? (x / s.total) * 100 : 0}%`;
  return (
    <span className={ui.cellStack} title={`Output per 1M: provider ${perM(s.provider)}, CUSP ${perM(s.cusp)}, developer ${perM(s.developer)}${s.royalty ? `, royalty ${perM(s.royalty)}` : ""}`}>
      <span>
        {perM(e.pricing.prompt)} / {perM(e.pricing.completion)}
      </span>
      <span className={styles.split} aria-hidden="true">
        <span className={styles.splitProvider} style={{ width: w(s.provider) }} />
        <span className={styles.splitCusp} style={{ width: w(s.cusp) }} />
        <span className={styles.splitDev} style={{ width: w(s.developer + s.royalty) }} />
      </span>
    </span>
  );
}

export function ModelView() {
  const { id, ready } = useRouteId(2);
  const { api } = useApi();
  const [show, setShow] = useState<"routable" | "all">("all");
  const models = useQuery((a) => a.models(), []);
  const eps = useQuery((a) => a.endpoints(id ?? "", { includeOffline: true }), [id], { enabled: !!id, refreshMs: 30_000 });
  const model = models.data?.find((m) => m.id === id) ?? null;

  if (!ready) return <Skeleton h={240} />;
  if (!id) return <Empty title="No model in this address">Open a model from the catalogue.</Empty>;
  if (models.data && !model) {
    return (
      <Empty title="This model is not in the catalogue" action={<MiniLink href="/app/models">All models</MiniLink>}>
        <span className={ui.mono}>{id}</span> is not listed by {models.source === "live" ? "the gateway" : "the sample data"}.
      </Empty>
    );
  }

  const rows = (eps.data?.data ?? []).filter((e) => show === "all" || e.routable).sort((a, b) => Number(b.routable) - Number(a.routable) || Number(a.pricing?.completion ?? 1e9) - Number(b.pricing?.completion ?? 1e9));
  const anyCoverage = rows.some((e) => e.tier_coverage != null);
  const anyUptime = rows.some((e) => e.uptime_7d != null);

  return (
    <>
      <PageHeader
        eyebrow="model"
        title={model ? (model.cusp.auto ? model.name : <ModelLabel id={model.id} author={model.owned_by} size={24}>{model.name}</ModelLabel>) : <Skeleton w={220} h={28} />}
        tag={<SourceTag source={eps.source ?? models.source} />}
        description={plainDescription(model?.description)}
        actions={
          <>
            <MiniLink href={`/app/playground?model=${encodeURIComponent(id)}`} solid>
              Try it in the playground
            </MiniLink>
            <MiniLink href="/app/models">All models</MiniLink>
          </>
        }
      />

      <section className={pages.section}>
        <Panel
          flush
          title="Providers"
          subtitle="Shown price = the provider's price + 2% CUSP fee + 1% to the model developer, plus any royalty the developer set."
          actions={
            <Segmented
              label="Endpoints"
              value={show}
              onChange={setShow}
              options={[
                { value: "all", label: "All" },
                { value: "routable", label: "Routable" },
              ]}
            />
          }
        >
          <div className={styles.legend} style={{ padding: "10px 16px 0" }}>
            <span>
              <i className={styles.splitProvider} />
              Provider
            </span>
            <span>
              <i className={styles.splitCusp} />
              CUSP fee
            </span>
            <span>
              <i className={styles.splitDev} />
              Model developer
            </span>
          </div>
          {eps.error ? (
            <div style={{ padding: 16 }}>
              <ErrorNote error={eps.error} onRetry={eps.reload} />
            </div>
          ) : eps.loading && !eps.data ? (
            <div style={{ padding: 16, display: "grid", gap: 10 }}>
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} h={22} />
              ))}
            </div>
          ) : rows.length === 0 ? (
            <div style={{ padding: 16 }}>
              {model?.cusp.community ? (
                <Empty title="Its provider is offline">Only the provider that published this model serves it, and no other model stands in for it. Requests for it are refused until its node is back.</Empty>
              ) : (
                <Empty title={show === "routable" ? "No routable endpoint right now" : "No provider serves this model yet"} action={<MiniLink href="/app/provider">Serve it yourself</MiniLink>}>
                  Requests for this model are refused until a provider with a valid offer connects. Anyone with the hardware can run a node and serve it.
                </Empty>
              )}
            </div>
          ) : (
            <div className={`${ui.tableWrap} ${ui.fit}`}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>Provider</th>
                    <th>In / out per 1M</th>
                    <th>Build</th>
                    <th className={ui.num}>Context</th>
                    <th>Tier</th>
                    <th className={ui.num}>Score</th>
                    <th className={ui.num}>Uptime 7d</th>
                    <th className={ui.num}>TTFT p50</th>
                    <th className={ui.num}>Speed</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((e) => (
                    <Fragment key={`${e.provider}-${e.node}`}>
                      <tr className={cx(!e.routable && styles.offline)}>
                        <td data-wide>
                          <Link className={ui.rowLink} href={`/app/providers/${e.provider}`}>
                            <span className={ui.cellStack}>
                              <span>{e.name}</span>
                              <span className={ui.cellSub}>
                                {addr(e.provider, 4)}
                                {e.operator === "cusp" ? (
                                  <>
                                    <span className={ui.vrule} aria-hidden="true" />
                                    run by CUSP
                                  </>
                                ) : null}
                              </span>
                            </span>
                          </Link>
                        </td>
                        <td data-label="In / out per 1M">
                          <Split e={e} />
                        </td>
                        <td data-label="Build">
                          <span className={ui.cellStack}>
                            <span className={ui.mono}>{e.quantization}</span>
                            <span className={cx(ui.cellSub, styles.engine)}>
                              {e.engine ?? "engine not reported"}
                              {e.gpu_class ? `, ${e.gpu_class}` : ""}
                            </span>
                          </span>
                        </td>
                        <td data-label="Context" className={ui.num}>{contextLen(e.context_length)}</td>
                        <td data-label="Tier">
                          <span className={ui.cellStack}>
                            <TierTag tier={e.tier} />
                            {anyCoverage ? <span className={ui.cellSub}>{e.tier_coverage ?? "coverage not reported"}</span> : null}
                          </span>
                        </td>
                        <td data-label="Score" className={ui.num}>{score(e.score_bps)}</td>
                        <td data-label="Uptime 7d" className={ui.num}>{anyUptime ? pct(e.uptime_7d ?? null) : <span className={ui.muted} title="The gateway does not report uptime yet">—</span>}</td>
                        <td data-label="TTFT p50" className={ui.num}>{ms(e.ttft_p50_ms)}</td>
                        <td data-label="Speed" className={ui.num}>{tps(e.tps_p50)}</td>
                        <td data-label="Status">
                          <RouteTag e={e} />
                        </td>
                      </tr>
                      <RouteReasonRow e={e} cols={10} />
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </section>

      {model ? (
        <section className={pages.section}>
          <div className={pages.twoColWide}>
            <Panel title="Call it" subtitle="The same request works with the SDKs and agents you already use.">
              <Snippets input={{ baseUrl: api.baseUrl ?? BUILD_API_URL, model: model.id }} kinds={["ts", "curl", "py", "ai"]} />
            </Panel>
            {model.cusp.community ? (
              <ModelFile m={model} />
            ) : (
            <Panel title="Pinned builds" subtitle="A provider must serve one of these exact file sets. The receipt names which.">
              <div className={pages.stack}>
                <KV
                  rows={[
                    ["Licence", model.cusp.licence],
                    ["Weights", !model.cusp.hf_repo ? "The model picked for each request" : <a key="hf" className={ui.linkish} href={`https://huggingface.co/${model.cusp.hf_repo}`} target="_blank" rel="noreferrer">{model.cusp.hf_repo}</a>],
                    ["Context", contextLen(model.context_length)],
                    ["Supports", [model.cusp.supports.tools && "tools", model.cusp.supports.json && "JSON", model.cusp.supports.reasoning && "reasoning"].filter(Boolean).join(", ") || "text"],
                  ]}
                />
                {model.cusp.manifests.map((m) => (
                  <KV
                    key={m.root}
                    rows={[
                      ["Build", <span key="q" className={ui.mono}>{m.quantization}{m.file ? `, ${m.file}` : ""}</span>],
                      ["Manifest", <span key="r" className={ui.mono} title={m.root}>{hexShort(m.root, 8)}</span>],
                      ["Commit", <a key="c" className={ui.linkish} href={`https://huggingface.co/${m.repo}/tree/${m.commit}`} target="_blank" rel="noreferrer">{m.commit.slice(0, 10)}</a>],
                    ]}
                  />
                ))}
              </div>
            </Panel>
            )}
          </div>
        </section>
      ) : null}
    </>
  );
}

/** What a community model is, as its provider states it, and how a buyer with the file can compare. */
function ModelFile({ m }: { m: ApiModel }) {
  const copy = useCopy();
  const { creator, fingerprint, file, base, measured, speed } = m.cusp;
  return (
    <Panel title="The file" subtitle="Stated by the provider that serves it. CUSP does not check that this file is what ran.">
      <div className={pages.stack}>
        <KV
          rows={[
            ["Published by", <Link key="p" className={ui.linkish} href={`/app/providers/${creator?.provider}`}>{creator?.handle}</Link>],
            ["Made from", base && /^[\w-][\w.-]*\/[\w-][\w.-]*$/.test(base) ? <a key="b" className={ui.linkish} href={`https://huggingface.co/${base}`} target="_blank" rel="noreferrer nofollow">{base}</a> : (base ?? "not stated")],
            ["Build", [m.cusp.quantization, m.cusp.format?.toUpperCase(), m.cusp.architecture].filter(Boolean).join(", ")],
            ["File", file ?? "not stated"],
            ["Size", gigabytes(m.cusp.size_bytes)],
            ["Context", contextLen(m.context_length)],
            ["Supports", [m.cusp.supports.tools && "tools", m.cusp.supports.json && "JSON", m.cusp.supports.reasoning && "reasoning"].filter(Boolean).join(", ") || "text"],
            ["Speed", `${speedWords(speed)}${speed ? (speed.source === "live" ? ", from recent requests" : ", measured on its machine") : ""}`],
            ...(measured ? ([["Measured", `${measured.memory_mib ? `${gigabytes(measured.memory_mib * 1024 ** 2)} of memory, ` : ""}${dateTime(measured.at)}`]] as [string, string][]) : []),
          ]}
        />
        <div className={styles.fingerprint}>
          <p>Every receipt for this model carries this fingerprint, the sha256 of its weights. If you have the file, compare:</p>
          <CodeBlock code={`${fingerprint}\n\nshasum -a 256 ${file && /^[\w.-]+$/.test(file) ? file : "<the file>"}`} label="fingerprint" onCopy={() => copy(fingerprint ?? "", "Fingerprint copied")} />
        </div>
      </div>
    </Panel>
  );
}
