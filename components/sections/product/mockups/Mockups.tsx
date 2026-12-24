/**
 * CUSP product mockups. Each is drawn at a fixed design size (half the 2x size of
 * the Framer mockup source) and scaled into place by <ScaleToFit>.
 * Field names follow docs/spec.md (receipt v1, routing, payments, score, developer
 * vaults). Every number is sample data and is labelled so.
 */
import type { ReactNode } from "react";
import { PxGlyph, glyphs } from "../PixelIcon";
import s from "./Mockups.module.css";

export const mockupSize = {
  route: { width: 520, height: 265 },
  serve: { width: 540, height: 272 },
  pay: { width: 488, height: 237 },
  example: { width: 378, height: 236 },
} as const;

const blue = "#3d6cf0";
const green = "#5fc95f";
const yellow = "#f2bd2c";
const indigo = "#4d6ef2";
const lilac = "#a99cf5";

/* ------------------------------------------------------------------ */
/* How It Works                                                          */
/* ------------------------------------------------------------------ */

export function RouteMock() {
  return (
    <div className={s.stage}>
      <div className={`${s.abs} ${s.bubble}`}>
        Qwen3 8B, sorted by price, minimum tier audited, at most $0.40 per 1M output tokens
      </div>
      <div className={`${s.abs} ${s.tail}`} />
      <div className={`${s.abs} ${s.status}`}>
        <span className={s.dots}>
          <i />
          <i />
          <i />
        </span>
        Routing across 3 endpoints…
      </div>
      <div className={`${s.abs} ${s.tag}`}>Sample data</div>
      <div className={`${s.abs} ${s.panel}`}>
        <div className={s.tabs}>
          <div className={`${s.tab} ${s.tabOn}`}>
            <PxGlyph pattern={glyphs.route} color={blue} />
            Route
          </div>
          <div className={s.tab}>
            <PxGlyph pattern={glyphs.sign} color={green} />
            Sign
          </div>
          <div className={s.tab}>
            <PxGlyph pattern={glyphs.pay} color={yellow} />
            Pay
          </div>
          <div className={s.tab}>
            <PxGlyph pattern={glyphs.node} color={indigo} />
            Score
          </div>
        </div>
        <div className={s.box}>
          <div className={s.ph}>
            <svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 2l2.2 7.8L22 12l-7.8 2.2L12 22l-2.2-7.8L2 12l7.8-2.2z" fill="#2a2a2a" />
            </svg>
            Hold placed: worst case $0.0021, seed 41872
          </div>
          <div className={s.row}>
            <div className={s.sq}>+</div>
            <div className={s.pill}>
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="#1b1b1b"
                strokeWidth="1.8"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M13 2L4 14h7l-1 8 9-12h-7z" />
              </svg>
              provider.sort
            </div>
            <div className={s.go} aria-hidden="true">
              {[5, 11, 15, 9, 13, 6].map((h, i) => (
                <i key={i} style={{ height: h }} />
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const docLines: [number, number, number][] = [
  [19, 21, 77],
  [19, 40, 39],
  [66, 40, 55],
  [19, 59, 77],
  [19, 76, 97],
  [19, 93, 164],
  [19, 110, 148],
  [19, 127, 56],
  [83, 127, 55],
  [147, 127, 36],
  [19, 144, 105],
  [19, 161, 97],
  [19, 178, 164],
  [19, 195, 164],
  [19, 212, 164],
];

export function ServeMock() {
  return (
    <div className={s.stage}>
      <div className={`${s.abs} ${s.log}`} style={{ left: 0, top: 1 }} aria-hidden="true">
        {"request:\n> seed assigned\n> request hash pinned\n> sent to the node\n\nnode:\n> engine streams\n> engine's own usage\n> receipt signed"}
      </div>
      <div className={`${s.abs} ${s.log}`} style={{ right: 0, top: 1, textAlign: "right" }} aria-hidden="true">
        {"gateway:\n> signer registered\n\nchecks:\n→ signature ok\n→ hashes match bytes\n\nreceipt:\n+ countersigned\n+ sent to the buyer\n+ anchored hourly"}
      </div>
      <div className={`${s.abs} ${s.doc}`} aria-hidden="true">
        <div className={s.fold} />
        {docLines.map(([left, top, width], i) => (
          <div key={i} className={s.ln} style={{ left, top, width }} />
        ))}
      </div>
      <div className={`${s.abs} ${s.chip} ${s.float}`} style={{ left: 89, top: 93 }}>
        <PxGlyph pattern={glyphs.sign} color={green} />
        Receipt signed by the node
      </div>
      <div className={`${s.abs} ${s.chip} ${s.float} ${s.float2}`} style={{ left: 300, top: 149 }}>
        <PxGlyph pattern={glyphs.pay} color={yellow} />
        Hashes match the stream
      </div>
      <div className={`${s.abs} ${s.chip} ${s.float} ${s.float3}`} style={{ left: 200, top: 236 }}>
        <PxGlyph pattern={glyphs.node} color={lilac} />
        Countersigning…
      </div>
    </div>
  );
}

const stroke = { fill: "none", stroke: "#1b1b1b", strokeWidth: 1.8, strokeLinecap: "round" as const };

export function PayMock() {
  return (
    <div className={s.stage}>
      <div className={`${s.abs} ${s.settleCard}`}>
        <p className={s.t} style={{ color: "#3a3a3a", marginTop: 0 }}>
          Request 01JH4Q: receipt checks passed
        </p>
        <p className={s.t} style={{ marginTop: 14 }}>
          Usage: 912 in, 1,184 out
        </p>
        <p className={s.t}>Provider price: $0.000301</p>
        <p className={s.t}>
          <span className={s.sel}>Charged with 3% fees: $0.00031</span>
        </p>
        <p className={s.t} style={{ color: "#9a9a9a" }}>
          Provider voucher: cumulative $4.81
        </p>
        <p className={s.t} style={{ color: "#c9c9c9" }}>
          1% to the model’s developer vault.
        </p>
        <p className={s.t} style={{ color: "#e3e3e3" }}>
          Sample data, devnet test value.
        </p>
      </div>
      <div className={`${s.abs} ${s.bar}`} style={{ right: 14, top: 2 }}>
        <div className={s.b}>
          <svg width="14" height="14" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
            <path d="M20 12a8 8 0 1 1-2.3-5.7" />
            <path d="M20 4v5h-5" />
          </svg>
          Settle
        </div>
        <div className={s.ic} aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 24 24" {...stroke}>
            <rect x="7" y="7" width="13" height="13" rx="2" />
            <path d="M4 16V5a1 1 0 0 1 1-1h11" />
          </svg>
        </div>
        <div className={s.ic} aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 24 24" {...stroke}>
            <rect x="4" y="4" width="16" height="16" rx="3" />
            <path d="M8 4v5h8V4M8 20v-6h8v6" />
          </svg>
        </div>
        <div className={s.ic} aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 24 24" {...stroke}>
            <circle cx="18" cy="5" r="2.5" />
            <circle cx="6" cy="12" r="2.5" />
            <circle cx="18" cy="19" r="2.5" />
            <path d="M8.2 10.8l7.6-4.4M8.2 13.2l7.6 4.4" />
          </svg>
        </div>
      </div>
      <div className={`${s.abs} ${s.bar}`} style={{ left: 2, bottom: 2, gap: 2 }}>
        <div className={s.barPill}>Capture</div>
        <div className={s.barPill}>Voucher</div>
        <div className={s.barPill}>Vault</div>
        <div className={s.barPill} style={{ color: "#9a9a9a" }}>
          Score
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Examples                                                              */
/* ------------------------------------------------------------------ */

function ExampleCard({ children, padding }: { children: ReactNode; padding?: string }) {
  return (
    <div className={s.stage}>
      <div className={`${s.abs} ${s.exCard}`} style={padding ? { padding } : undefined}>
        {children}
      </div>
    </div>
  );
}

function Kebab() {
  return (
    <div style={{ marginLeft: "auto", display: "flex", flexDirection: "column", gap: 2.5 }} aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <i key={i} style={{ width: 3, height: 3, borderRadius: 1.5, background: "#8a8a8a", display: "block" }} />
      ))}
    </div>
  );
}

const scoreFields = ["Reliability (R)", "Model checks (V)", "Latency (L)", "Throughput (T)"];

export function ScoreMock() {
  return (
    <ExampleCard>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <div className={s.av}>
          <PxGlyph pattern={glyphs.route} color={blue} cell={3} />
        </div>
        <div>
          <div style={{ fontSize: 11.5 }}>Provider endpoint</div>
          <div style={{ fontSize: 11.5, fontStyle: "italic", color: "#8a8a8a", marginTop: 2 }}>
            qwen/qwen3-8b, one manifest
          </div>
        </div>
        <Kebab />
      </div>
      <div style={{ fontSize: 12.5, marginTop: 14 }}>CUSP Score: 14 days, 7-day half-life</div>
      {scoreFields.map((field) => (
        <div key={field} className={s.scoreRow}>
          <span>{field}</span>
          <div className={s.track} />
        </div>
      ))}
      <div className={s.note}>
        Daily root posted on chain.
        <br />Anyone can publish a leaf with its proof.
      </div>
    </ExampleCard>
  );
}

export function ReceiptMock() {
  return (
    <ExampleCard padding="17px 23px">
      <div style={{ display: "flex", alignItems: "center", gap: 11, fontSize: 11 }}>
        <svg width="13" height="13" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
          <path d="M20 12H5M11 6l-6 6 6 6" />
        </svg>
        Receipt v1
      </div>
      <div className={s.hr} />
      <div>
        <span className={s.lbl}>Model:</span>
        <span className={s.cp}>
          <PxGlyph pattern={glyphs.pay} color={lilac} cell={2} gap={0.5} />
          qwen/qwen3-8b <span style={{ color: "#9a9a9a" }}>×</span>
        </span>
      </div>
      <div className={s.hr} />
      <div style={{ fontSize: 11 }}>
        <span className={s.lbl}>Manifest:</span>9f3c…a41e, Q4_K_M, llama.cpp
      </div>
      <div className={s.hr} />
      <table className={s.table}>
        <thead>
          <tr>
            <th>Check</th>
            <th>Against</th>
            <th>Result</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Provider signature</td>
            <td style={{ color: "#9a9a9a" }}>Receipt key</td>
            <td className={s.num}>ok</td>
          </tr>
          <tr>
            <td>Request and response hashes</td>
            <td style={{ color: "#9a9a9a" }}>Your bytes</td>
            <td className={s.num}>ok</td>
          </tr>
          <tr>
            <td style={{ color: "#b8b8b8" }}>Hourly anchor proof</td>
            <td style={{ color: "#c8c8c8" }}>Devnet root</td>
            <td className={s.num} style={{ color: "#b8b8b8" }}>
              pending
            </td>
          </tr>
        </tbody>
      </table>
      <div style={{ marginTop: 7, fontSize: 9.5, color: "#c4c4c4" }}>
        Sample receipt. Signed means claimed, not proven to have run.
      </div>
    </ExampleCard>
  );
}

const vaultSteps = [
  "Commit a signed cusp.json",
  "Claim checked against Hugging Face",
  "7-day challenge window",
  "Finalize the claim",
  "Withdraw accrued USDC",
];
const demoColors = ["#8f8f8f", "#8f8f8f", "#8f8f8f", "#c4c4c4", "#d9d9d9"];

export function VaultMock() {
  return (
    <ExampleCard padding="20px 22px">
      <div style={{ display: "flex", gap: 5 }}>
        <div className={s.thumb}>
          <PxGlyph pattern={glyphs.vault} color={green} cell={4} gap={1} />
        </div>
        <div className={s.sideThumbs} aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
        </div>
        <div style={{ marginLeft: 9, flex: 1 }}>
          <div style={{ fontSize: 12 }}>Developer vault</div>
          <div style={{ fontSize: 10, color: "#8f8f8f", marginTop: 5, fontStyle: "italic" }}>
            keyed by the manifest root
          </div>
          <div style={{ fontSize: 10.5, color: "#9a9a9a", marginTop: 9, lineHeight: 1.35 }}>
            1% of settled spend accrues daily, claimed or not.
          </div>
        </div>
      </div>
      <ol>
        {vaultSteps.map((step, i) => (
          <li key={step} className={s.ck} style={{ color: demoColors[i] }}>
            <span className={s.ckBox} aria-hidden="true">
              {i + 1}
            </span>
            {step}
          </li>
        ))}
      </ol>
    </ExampleCard>
  );
}

/* ------------------------------------------------------------------ */
/* Run a node                                                            */
/* ------------------------------------------------------------------ */

const nodeRows = [
  { name: "qwen/qwen3-8b · Q4_K_M", on: true },
  { name: "google/gemma-4-26b-a4b-it", on: false },
  { name: "openai/gpt-oss-20b", on: false },
];

export function NodeMock() {
  return (
    <ExampleCard padding="17px 22px">
      <div className={s.gwHead}>
        <PxGlyph pattern={glyphs.node} color={indigo} cell={2.5} />
        cusp-node
        <span className={s.gwPill}>Building · devnet</span>
      </div>
      <div className={s.hr} />
      <div className={`${s.gwReq} ${s.mono}`}>
        <span className={s.gwVerb}>WSS</span>
        /v1/node/connect
        <span style={{ marginLeft: "auto", color: "#9a9a9a" }}>dials out, no open port</span>
      </div>
      {nodeRows.map((row) => (
        <div key={row.name} className={`${s.gwRow} ${row.on ? s.gwRowOn : ""}`}>
          <span className={s.radio} aria-hidden="true" />
          {row.name}
          <span className={s.gwBond} style={{ marginLeft: "auto" }}>
            offer on chain
          </span>
          <span style={{ fontSize: 9, color: "#b0b0b0" }}>Score</span>
          <div className={s.track} />
        </div>
      ))}
      <div className={s.gwReceipt}>
        <div>
          <span className={s.ok} aria-hidden="true" />
          <b>Admission:</b> canaries, token parity and a throughput run
        </div>
        <div>
          <span className={s.ok} aria-hidden="true" />
          <b>Earnings:</b> a voucher after every checked response
        </div>
      </div>
    </ExampleCard>
  );
}

/* ------------------------------------------------------------------ */
/* Results figure tiles                                                  */
/* ------------------------------------------------------------------ */

export function FigureTile({ value, label }: { value: string; label: string }) {
  return (
    <div className={s.tile}>
      <span className={`${s.tileValue} ${value.length > 5 ? s.tileValueSmall : ""}`}>{value}</span>
      <span className={s.tileLabel}>{label}</span>
    </div>
  );
}
