"use client";

/** Settings: which gateway this browser reads (or sample data), and the gateway session. */
import { useEffect, useState, type FormEvent } from "react";
import { BUILD_API_URL, normalizeApiUrl } from "@/lib/cusp/config";
import { addr, dateTime } from "@/lib/cusp/format";
import { useAction, useApi } from "../api";
import { ActionButton, Field, Input, KV, MiniButton, PageHeader, Panel, SourceTag, ui } from "../ui";
import pages from "../pages.module.css";

export function SettingsView() {
  const { api, setGateway, session, signOut } = useApi();
  const [url, setUrl] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const { run, pending } = useAction();
  useEffect(() => setUrl(api.baseUrl ?? ""), [api.baseUrl]);

  async function save(e: FormEvent) {
    e.preventDefault();
    const next = normalizeApiUrl(url);
    if (!next) return setErr("Enter an http(s) address, such as https://cusp-api.example.com");
    setErr(null);
    const ok = await run(
      "check",
      async () => {
        const res = await fetch(`${next}/v1/status`);
        if (!res.ok) throw new Error(`${next} answered ${res.status} to /v1/status; is it a CUSP gateway?`);
        return true;
      },
      "Gateway connected",
    );
    if (ok) setGateway(next);
  }

  return (
    <>
      <PageHeader eyebrow="account" title="Settings" tag={<SourceTag source={api.source} />} description="Settings are kept in this browser only." />

      <section className={pages.section}>
        <div className={pages.twoCol}>
          <Panel title="Gateway" subtitle="The CUSP gateway this app reads and sends prompts to.">
            <form className={pages.form} onSubmit={save}>
              <Field label="Gateway address" htmlFor="gw" hint={err ?? `Default: ${BUILD_API_URL}`}>
                <Input id="gw" value={url} onChange={(e) => setUrl(e.target.value)} placeholder={BUILD_API_URL} spellCheck={false} />
              </Field>
              <div className={pages.row}>
                <ActionButton type="submit" busy={pending === "check"}>
                  Connect
                </ActionButton>
                <MiniButton onClick={() => setGateway(BUILD_API_URL)}>Use the default</MiniButton>
                <MiniButton onClick={() => setGateway(null)}>Use sample data</MiniButton>
              </div>
            </form>
          </Panel>

          <Panel title="Session" subtitle="Signing in signs one plain-text message. It is not a transaction.">
            {session ? (
              <div className={pages.stack}>
                <KV
                  rows={[
                    ["Account", <span key="a" className={ui.mono}>{addr(session.account, 6)}</span>],
                    ["Expires", dateTime(session.expiresAt * 1000)],
                  ]}
                />
                <div>
                  <MiniButton onClick={signOut}>Sign out of the gateway</MiniButton>
                </div>
              </div>
            ) : (
              <p className={pages.fine}>{api.source === "live" ? "Not signed in. Use Sign in at the top of the page." : "Sample data has no sessions."}</p>
            )}
          </Panel>
        </div>
      </section>
    </>
  );
}
