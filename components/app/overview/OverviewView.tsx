"use client";

/** Developer home: the network at a glance, the three steps to a first call, code to paste, and the models. */
import Link from "next/link";
import { BUILD_API_URL } from "@/lib/cusp/config";
import { contextLen, perM } from "@/lib/cusp/format";
import { sortTiers } from "@/lib/cusp/tiers";
import { useApi, useCopy, useQuery } from "../api";
import { ErrorNote, KV, MiniButton, MiniLink, PageHeader, Panel, Skeleton, SourceTag, TierTag, ui } from "../ui";
import pages from "../pages.module.css";
import styles from "./Overview.module.css";
import { NetworkCards } from "./NetworkCards";
import { Snippets } from "./Snippets";

export function OverviewView() {
  const { api, session } = useApi();
  const copy = useCopy();
  const models = useQuery((a) => a.models(), []);
  const base = `${api.baseUrl ?? BUILD_API_URL}/v1`;
  const first = models.data?.find((m) => m.cusp.endpoints > 0) ?? models.data?.[0];

  return (
    <>
      <PageHeader
        eyebrow="developer"
        title="Open models, one API, a receipt for every answer"
        description="Point any OpenAI-compatible SDK or agent at CUSP. The network routes each request to a provider by price, speed and score, and the node that answers signs a receipt your browser can check."
        actions={
          <>
            <MiniLink href="/app/playground" solid>
              Open the playground
            </MiniLink>
            <MiniLink href="/app/models">Browse models</MiniLink>
          </>
        }
      />

      <section className={pages.section}>
        <NetworkCards />
      </section>

      <section className={pages.section}>
        <div className={pages.twoColWide}>
          <Panel title="Quickstart" subtitle="Three steps to a first call. Each answer carries its signed receipt on the final stream chunk.">
            <div className={pages.stack}>
              <ol className={styles.steps}>
                <li>
                  <b>Sign in.</b> {session ? "Done: this browser holds a gateway session." : "Connect a Solana wallet and sign one message. New accounts get starter credits."}
                </li>
                <li>
                  <b>Create a key</b> on the{" "}
                  <Link className={ui.linkish} href="/app/keys">
                    API keys
                  </Link>{" "}
                  page. It is shown once.
                </li>
                <li>
                  <b>Point your client at</b>{" "}
                  <span className={styles.base}>
                    <code className={ui.mono}>{base}</code>
                    <MiniButton onClick={() => copy(base, "Base URL copied")}>Copy</MiniButton>
                  </span>
                </li>
              </ol>
              {first ? <Snippets input={{ baseUrl: api.baseUrl ?? BUILD_API_URL, model: first.id }} /> : <Skeleton h={180} />}
            </div>
          </Panel>

          <div className={pages.col}>
            <Panel title="For agents" subtitle="Agents read the same API. Give yours the docs and the MCP server.">
              <KV
                rows={[
                  ["llms.txt", <Link key="l" className={ui.linkish} href="/llms.txt">/llms.txt</Link>],
                  ["MCP server", <code key="m" className={ui.mono}>agents/src/mcp/server.ts</code>],
                  ["Agent Kit", <code key="a" className={ui.mono}>createCuspPlugin()</code>],
                ]}
              />
            </Panel>
            <Panel title="What a receipt proves" subtitle="Every answer is signed. Some are checked further. Each tier says what it does not prove.">
              <MiniLink href="/app/models#tiers">The five tiers</MiniLink>
            </Panel>
          </div>
        </div>
      </section>

      <section className={pages.section}>
        <Panel title="Models" actions={<SourceTag source={models.source} />} flush>
          {models.error ? (
            <div style={{ padding: 16 }}>
              <ErrorNote error={models.error} onRetry={models.reload} />
            </div>
          ) : (
            <div className={ui.tableWrap}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>Model</th>
                    <th className={ui.num}>Context</th>
                    <th className={ui.num}>From, in / out per 1M</th>
                    <th className={ui.num}>Endpoints</th>
                    <th>Tiers</th>
                  </tr>
                </thead>
                <tbody>
                  {models.loading && !models.data
                    ? [0, 1, 2].map((i) => (
                        <tr key={i}>
                          <td colSpan={5}>
                            <Skeleton h={14} />
                          </td>
                        </tr>
                      ))
                    : (models.data ?? []).map((m) => (
                        <tr key={m.id}>
                          <td>
                            <Link className={ui.rowLink} href={`/app/models/${m.id}`}>
                              <span className={ui.cellStack}>
                                <span>{m.name}</span>
                                <span className={ui.cellSub}>{m.id}</span>
                              </span>
                            </Link>
                          </td>
                          <td className={ui.num}>{contextLen(m.context_length)}</td>
                          <td className={ui.num}>{m.cusp.pricing.prompt == null ? "No live endpoint" : `${perM(m.cusp.pricing.prompt)} / ${perM(m.cusp.pricing.completion)}`}</td>
                          <td className={ui.num}>{m.cusp.endpoints}</td>
                          <td>
                            <span style={{ display: "inline-flex", gap: 4, flexWrap: "wrap" }}>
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
    </>
  );
}
