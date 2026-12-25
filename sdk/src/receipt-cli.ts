#!/usr/bin/env -S npx tsx
/**
 * cusp-receipt: check a CUSP answer from the command line, with the SDK's own `verify` (./receipt-verify.ts).
 *
 *   cusp-receipt verify <request id | file.json | ->  [--response FILE] [--request FILE]
 *                       [--api URL] [--rpc URL] [--offline] [--gateway] [--json]
 *
 * The argument is a request id (the evidence is read from GET /v1/generation, which is public), or a file holding the
 * evidence in any shape CUSP hands out: a completion body, a stream's chunks as a JSON array, the `cusp` object, a
 * generation record or a bare signed receipt (`-` reads it from stdin). `--response` and `--request` are the answer
 * and the request you hold, to check both hashes.
 *
 * Unless `--offline`, two facts are read from Solana devnet (a public RPC, or --rpc): whether the receipt key is
 * registered to the provider, and the root in the hour's anchor account. Every signature, hash and time is checked
 * here, not by the gateway. `--gateway` prints the gateway's own verdict (POST /v1/receipts/verify) instead, which can
 * also check the request and answer it keeps for 7 days.
 *
 * Exits 0 when no check fails, 1 when one does, 2 on bad input.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { Connection, PublicKey } from "@solana/web3.js";

import { CuspProgramClient } from "./program/client";
import { DEVNET_RPC } from "./program/constants";
import { evidenceOf, verify, type AnswerCheck, type AnswerVerdict, type VerifyOptions } from "./receipt-verify";
import type { BuyerRequest } from "./response";

export const DEFAULT_API = "https://api.cusp.fi";
const REQUEST_ID = /^[0-9A-Za-z_-]{6,64}$/;

interface Args {
  target: string;
  response?: string;
  request?: string;
  api: string;
  rpc: string;
  offline: boolean;
  gateway: boolean;
  json: boolean;
}

export function parseArgs(argv: string[]): Args | string {
  const [cmd, ...rest] = argv;
  if (cmd !== "verify") return "usage: cusp-receipt verify <request id | file.json | -> [--response FILE] [--request FILE] [--api URL] [--rpc URL] [--offline] [--gateway] [--json]";
  const a: Args = { target: "", api: DEFAULT_API, rpc: DEVNET_RPC, offline: false, gateway: false, json: false };
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i]!;
    const val = () => {
      const v = rest[++i];
      if (v === undefined) throw new Error(`${k} needs a value`);
      return v;
    };
    if (k === "--response") a.response = val();
    else if (k === "--request") a.request = val();
    else if (k === "--api") a.api = val().replace(/\/+$/, "");
    else if (k === "--rpc") a.rpc = val();
    else if (k === "--offline") a.offline = true;
    else if (k === "--gateway") a.gateway = true;
    else if (k === "--json") a.json = true;
    else if (k.startsWith("--")) return `unknown option ${k}`;
    else if (!a.target) a.target = k;
    else return `one receipt at a time: ${k} is extra`;
  }
  if (!a.target) return "give a request id, a file, or - for stdin";
  return a;
}

const readText = (path: string) => (path === "-" ? readFileSync(0, "utf8") : readFileSync(path, "utf8"));

function fileOrNull(path: string): string | null {
  try {
    return readText(path);
  } catch {
    return null;
  }
}

async function getJson(url: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
  if (!res.ok) throw new Error(body?.error?.message ?? `${url} answered ${res.status}`);
  return body;
}

/** What Solana says: is the key registered to this provider, and the root in the hour's anchor account. */
export async function readSolana(rpc: string, signer: string, epoch: number | null): Promise<{ keyOwner: string | null; root: string | null | undefined }> {
  const client = new CuspProgramClient(new Connection(rpc, "confirmed"));
  const owner = await client.receiptKeyOwner(new PublicKey(signer));
  const anchor = epoch === null ? undefined : await client.fetchAnchor("receipts", epoch);
  return { keyOwner: owner ? owner.toBase58() : null, root: anchor === undefined ? undefined : anchor ? anchor.root : null };
}

export function render(v: { ok: boolean; requestId: string | null; receiptHash: string | null; checks: AnswerCheck[] }): string {
  const word = { pass: "pass", fail: "FAIL", skip: "skip" } as const;
  const lines = [`Receipt for request ${v.requestId ?? "?"}${v.receiptHash ? ` (receipt hash ${v.receiptHash.slice(0, 16)}…)` : ""}`, ""];
  for (const c of v.checks) lines.push(`  ${word[c.status]}  ${c.label}`, `        ${c.says}`);
  const n = (s: AnswerCheck["status"]) => v.checks.filter((c) => c.status === s).length;
  lines.push("", `${n("pass")} passed, ${n("fail")} failed, ${n("skip")} not checked. ${v.ok ? "Nothing in this answer fails a check." : "This answer fails a check: do not rely on it."}`);
  return lines.join("\n");
}

export async function run(argv: string[], out: (s: string) => void = console.log): Promise<number> {
  const a = parseArgs(argv);
  if (typeof a === "string") {
    out(a);
    return 2;
  }
  const text = fileOrNull(a.target);
  if (text === null && !REQUEST_ID.test(a.target)) {
    out(`${a.target} is neither a file nor a request id`);
    return 2;
  }
  const request = a.request ? (JSON.parse(readText(a.request)) as BuyerRequest) : null;
  const response = a.response ? readText(a.response) : undefined;

  if (a.gateway) {
    const body = text === null ? { request_id: a.target, request, response } : { receipt: text, request, response };
    const v = (await getJson(`${a.api}/v1/receipts/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })) as {
      ok: boolean;
      request_id: string | null;
      receipt_hash: string | null;
      checks: AnswerCheck[];
    };
    const shown = { ok: v.ok, requestId: v.request_id, receiptHash: v.receipt_hash, checks: v.checks };
    out(a.json ? JSON.stringify(shown, null, 2) : `${render(shown)}\n(verdict from ${a.api}/v1/receipts/verify)`);
    return v.ok ? 0 : 1;
  }

  const evidenceInput = text ?? (await getJson(`${a.api}/v1/generation?id=${encodeURIComponent(a.target)}`));
  const found = evidenceOf(evidenceInput);
  const opts: VerifyOptions = { request };
  let unregistered = false;
  if (found && !a.offline) {
    const r = found.evidence.receipt.receipt;
    try {
      const s = await readSolana(a.rpc, r.signer, found.evidence.anchor?.epoch ?? null);
      opts.registeredSigners = s.keyOwner === r.provider ? [r.signer] : [];
      // Only CUSP's own nodes may run without a registered key (the gateway lists them as operator "cusp").
      const who = s.keyOwner === null && text === null ? ((await getJson(`${a.api}/v1/providers/${encodeURIComponent(r.provider)}`).catch(() => null)) as { operator?: string } | null) : null;
      unregistered = s.keyOwner === null && who?.operator !== undefined && who.operator !== "independent";
      opts.anchoredRoot = s.root;
    } catch (e) {
      out(`(could not read Solana at ${a.rpc}: ${(e as Error).message}; those checks are skipped)`);
    }
  }
  const v: AnswerVerdict = verify(evidenceInput, response, opts);
  if (unregistered) {
    // CUSP's own house nodes may serve without registering a key; an independent provider's key must be registered.
    const c = v.checks.find((x) => x.id === "registered");
    if (c) Object.assign(c, { status: "skip", says: "This receipt key is not registered on Solana. CUSP's own nodes may serve without one; an independent provider's key must be registered." });
    v.ok = v.checks.every((x) => x.status !== "fail");
  }
  out(a.json ? JSON.stringify(v, null, 2) : render(v));
  return v.ok ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  run(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e: unknown) => {
      console.error((e as Error).message ?? e);
      process.exit(2);
    },
  );
}
