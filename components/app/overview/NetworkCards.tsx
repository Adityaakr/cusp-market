"use client";

/**
 * Network stat cards from the gateway's own counters. Figures are never sample numbers: with sample data, or when
 * a counter is not reported, a card says so instead of showing a number.
 */
import Link from "next/link";
import { useEffect, useState } from "react";
import { REPO_URL } from "@/lib/cusp/config";
import { num, tokens } from "@/lib/cusp/format";
import { useQuery } from "../api";
import { Stat, StatGrid, ui } from "../ui";

const plural = (n: number | null, word: string) => (n == null ? `— ${word}s` : `${num(n)} ${word}${n === 1 ? "" : "s"}`);

type Release = { tag: string; at: string } | null;

/** The latest node release on GitHub; null when there is none yet, undefined while loading. */
function useLatestRelease(): Release | undefined | "error" {
  const [r, setR] = useState<Release | undefined | "error">(undefined);
  useEffect(() => {
    const repo = REPO_URL.replace("https://github.com/", "");
    fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: { accept: "application/vnd.github+json" } })
      .then(async (res) => {
        if (res.status === 404) return setR(null);
        if (!res.ok) return setR("error");
        const j = (await res.json()) as { tag_name: string; published_at: string };
        setR({ tag: j.tag_name, at: j.published_at });
      })
      .catch(() => setR("error"));
  }, []);
  return r;
}

export function NetworkCards() {
  const stats = useQuery((api) => api.networkStats(), [], { refreshMs: 30_000 });
  const release = useLatestRelease();
  const live = stats.source === "live" ? stats.data : undefined;
  const sample = stats.source === "sample";
  const missing = sample ? "—" : null;
  const hint = (reported: boolean, text: string) => (sample ? "Live figures only; this app is on sample data" : reported ? text : "Not reported by the gateway yet");
  // The home page's figures, one definition each (GET /v1/network/stats): requests served are answered requests,
  // tokens served their prompt plus completion tokens, and online is connected and seen in the last 12 minutes.
  const all = live?.all_time;
  const chain = live?.providers?.registered_on_chain;

  return (
    <StatGrid cols={4}>
      <Stat label="Requests served, all time" value={stats.error ? "—" : (missing ?? (live ? (all?.ok == null ? "—" : num(all.ok)) : null))} hint={stats.error ? stats.error.message : hint(all?.ok != null, live ? `${num(live.last_24h.ok)} in the last 24 hours` : "")} />
      <Stat label="Tokens served, all time" value={stats.error ? "—" : (missing ?? (live ? (all?.tokens_served == null ? "—" : tokens(all.tokens_served)) : null))} hint={hint(all?.tokens_served != null, live && live.last_24h.tokens_served != null ? `${tokens(live.last_24h.tokens_served)} in the last 24 hours` : "")} />
      <Stat label="Providers online now" value={stats.error ? "—" : (missing ?? (live ? num(live.live.providers) : null))} hint={hint(live?.live.providers != null, live ? `${chain == null ? "" : `${num(chain)} registered on chain, `}${plural(live.live.endpoints, "endpoint")} online` : "")} />
      <Stat
        label="Node software"
        value={release === undefined ? null : release && release !== "error" ? release.tag : "v0.1.0"}
        hint={
          release && release !== "error" ? (
            `Released ${new Date(release.at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`
          ) : (
            <>
              Packaged release coming soon.{" "}
              <Link className={ui.linkish} href="/app/provider">
                Run a node from source
              </Link>
            </>
          )
        }
      />
    </StatGrid>
  );
}
