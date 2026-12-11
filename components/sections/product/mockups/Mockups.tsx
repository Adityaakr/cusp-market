/**
 * CUSP product mockups. Each is drawn at a fixed design size (half the 2x size of
 * the Framer mockup source) and scaled into place by <ScaleToFit>.
 * Copy matches the CUSP Framer project; numbers are the product doc's worked
 * example and are labelled illustrative. Score fields carry no values because the
 * doc gives none.
 */
import type { ReactNode } from "react";
import { PxGlyph, glyphs } from "../PixelIcon";
import s from "./Mockups.module.css";

export const mockupSize = {
  register: { width: 520, height: 265 },
  escrow: { width: 540, height: 272 },
  settle: { width: 488, height: 237 },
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

export function RegisterMock() {
  return (
    <div className={s.stage}>
      <div className={`${s.abs} ${s.bubble}`}>
        Register my endpoint, post a 20% USDC bond and list 1,000M tokens for one delivery month
      </div>
      <div className={`${s.abs} ${s.tail}`} />
      <div className={`${s.abs} ${s.status}`}>
        <span className={s.dots}>
          <i />
          <i />
          <i />
        </span>
        Sealed auction running…
      </div>
      <div className={`${s.abs} ${s.tag}`}>Illustrative</div>
      <div className={`${s.abs} ${s.panel}`}>
        <div className={s.tabs}>
          <div className={`${s.tab} ${s.tabOn}`}>
            <PxGlyph pattern={glyphs.register} color={blue} />
            Register
          </div>
          <div className={s.tab}>
            <PxGlyph pattern={glyphs.bond} color={green} />
            Bond
          </div>
          <div className={s.tab}>
            <PxGlyph pattern={glyphs.sell} color={yellow} />
            Sell
          </div>
          <div className={s.tab}>
            <PxGlyph pattern={glyphs.escrow} color={indigo} />
            Escrow
          </div>
        </div>
        <div className={s.box}>
          <div className={s.ph}>
            <svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 2l2.2 7.8L22 12l-7.8 2.2L12 22l-2.2-7.8L2 12l7.8-2.2z" fill="#2a2a2a" />
            </svg>
            Clearing price: $0.30 per 1M tokens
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
              Sealed bid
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

export function EscrowMock() {
  return (
    <div className={s.stage}>
      <div className={`${s.abs} ${s.log}`} style={{ left: 0, top: 1 }} aria-hidden="true">
        {"sale:\n> clearing price set\n> advance to provider\n> 70% held in escrow\n\nredeem:\n> agent spends claims\n> per request\n> via payment channel"}
      </div>
      <div className={`${s.abs} ${s.log}`} style={{ right: 0, top: 1, textAlign: "right" }} aria-hidden="true">
        {"vouchers:\n> signed per channel\n\ndelivery:\n→ receipts batched\n→ claimed onchain\n\nescrow:\n+ release per batch\n+ provider paid\n+ window stays open"}
      </div>
      <div className={`${s.abs} ${s.doc}`} aria-hidden="true">
        <div className={s.fold} />
        {docLines.map(([left, top, width], i) => (
          <div key={i} className={s.ln} style={{ left, top, width }} />
        ))}
      </div>
      <div className={`${s.abs} ${s.chip} ${s.float}`} style={{ left: 89, top: 93 }}>
        <PxGlyph pattern={glyphs.bond} color={green} />
        Advance 30% at sale
      </div>
      <div className={`${s.abs} ${s.chip} ${s.float} ${s.float2}`} style={{ left: 300, top: 149 }}>
        <PxGlyph pattern={glyphs.sell} color={yellow} />
        Receipt batch claimed
      </div>
      <div className={`${s.abs} ${s.chip} ${s.float} ${s.float3}`} style={{ left: 200, top: 236 }}>
        <PxGlyph pattern={glyphs.escrow} color={lilac} />
        Releasing escrow…
      </div>
    </div>
  );
}

const stroke = { fill: "none", stroke: "#1b1b1b", strokeWidth: 1.8, strokeLinecap: "round" as const };

export function SettleMock() {
  return (
    <div className={s.stage}>
      <div className={`${s.abs} ${s.settleCard}`}>
        <p className={s.t} style={{ color: "#3a3a3a", marginTop: 0 }}>
          Settlement: delivery window closed
        </p>
        <p className={s.t} style={{ marginTop: 14 }}>
          Undelivered: 100M tokens
        </p>
        <p className={s.t}>Refund from escrow: $30</p>
        <p className={s.t}>
          <span className={s.sel}>Penalty from the bond: $15</span>
        </p>
        <p className={s.t} style={{ color: "#9a9a9a" }}>
          Total to claim holders: $45
        </p>
        <p className={s.t} style={{ color: "#c9c9c9" }}>
          Delivery record added to the provider’s Score.
        </p>
        <p className={s.t} style={{ color: "#e3e3e3" }}>
          Illustrative values, not quotes.
        </p>
      </div>
      <div className={`${s.abs} ${s.bar}`} style={{ right: 14, top: 2 }}>
        <div className={s.b}>
          <svg width="14" height="14" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
            <path d="M20 12a8 8 0 1 1-2.3-5.7" />
            <path d="M20 4v5h-5" />
          </svg>
          Claim $45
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
        <div className={s.barPill}>Refund</div>
        <div className={s.barPill}>Slash</div>
        <div className={s.barPill}>Score</div>
        <div className={s.barPill} style={{ color: "#9a9a9a" }}>
          Settle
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

const scoreFields = ["Share delivered", "Uptime", "Latency", "Spot check pass rate"];

export function ScoreMock() {
  return (
    <ExampleCard>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <div className={s.av}>
          <PxGlyph pattern={glyphs.register} color={blue} cell={3} />
        </div>
        <div>
          <div style={{ fontSize: 11.5 }}>Provider endpoint</div>
          <div style={{ fontSize: 11.5, fontStyle: "italic", color: "#8a8a8a", marginTop: 2 }}>
            open-weight model, one block
          </div>
        </div>
        <Kebab />
      </div>
      <div style={{ fontSize: 12.5, marginTop: 14 }}>CUSP Score: public delivery record</div>
      {scoreFields.map((field) => (
        <div key={field} className={s.scoreRow}>
          <span>{field}</span>
          <div className={s.track} />
        </div>
      ))}
      <div className={s.note}>
        Logging starts before trading.
        <br />A track record cannot be backdated.
      </div>
    </ExampleCard>
  );
}

export function CurveMock() {
  return (
    <ExampleCard padding="17px 23px">
      <div style={{ display: "flex", alignItems: "center", gap: 11, fontSize: 11 }}>
        <svg width="13" height="13" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
          <path d="M20 12H5M11 6l-6 6 6 6" />
        </svg>
        CUSP Curve
      </div>
      <div className={s.hr} />
      <div>
        <span className={s.lbl}>Model:</span>
        <span className={s.cp}>
          <PxGlyph pattern={glyphs.sell} color={lilac} cell={2} gap={0.5} />
          One open-weight model <span style={{ color: "#9a9a9a" }}>×</span>
        </span>
      </div>
      <div className={s.hr} />
      <div style={{ fontSize: 11 }}>
        <span className={s.lbl}>Delivery:</span>one delivery month
      </div>
      <div className={s.hr} />
      <table className={s.table}>
        <thead>
          <tr>
            <th>Price per 1M tokens</th>
            <th>Type</th>
            <th>Value</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Spot reference</td>
            <td style={{ color: "#9a9a9a" }}>Index</td>
            <td className={s.num}>$0.40</td>
          </tr>
          <tr>
            <td>Auction clearing</td>
            <td style={{ color: "#9a9a9a" }}>Primary</td>
            <td className={s.num}>$0.30</td>
          </tr>
          <tr>
            <td style={{ color: "#b8b8b8" }}>Auction clearing, next month</td>
            <td style={{ color: "#c8c8c8" }}>Primary</td>
            <td className={s.num} style={{ color: "#b8b8b8" }}>
              $0.31
            </td>
          </tr>
        </tbody>
      </table>
      <div style={{ marginTop: 7, fontSize: 9.5, color: "#c4c4c4" }}>
        Illustrative values from the worked example, not quotes.
      </div>
    </ExampleCard>
  );
}

const demoSteps = [
  "Register and bond",
  "Auction a block",
  "Redeem through an agent",
  "Settle the window",
  "Slash a missed delivery",
];
const demoColors = ["#8f8f8f", "#8f8f8f", "#8f8f8f", "#c4c4c4", "#d9d9d9"];

export function DemoMock() {
  return (
    <ExampleCard padding="20px 22px">
      <div style={{ display: "flex", gap: 5 }}>
        <div className={s.thumb}>
          <PxGlyph pattern={glyphs.demo} color={green} cell={4} gap={1} />
        </div>
        <div className={s.sideThumbs} aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
        </div>
        <div style={{ marginLeft: 9, flex: 1 }}>
          <div style={{ fontSize: 12 }}>Claim lifecycle</div>
          <div style={{ fontSize: 10, color: "#8f8f8f", marginTop: 5, fontStyle: "italic" }}>
            Solana · Anchor · USDC
          </div>
          <div style={{ fontSize: 10.5, color: "#9a9a9a", marginTop: 9, lineHeight: 1.35 }}>
            Every claim runs the same five steps onchain, settled in USDC.
          </div>
        </div>
      </div>
      <ol>
        {demoSteps.map((step, i) => (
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
/* Open Marketplace: the planned gateway                                 */
/* ------------------------------------------------------------------ */

const gatewayRows = [
  { name: "Provider endpoint 1", on: true },
  { name: "Provider endpoint 2", on: false },
  { name: "Provider endpoint 3", on: false },
];

export function GatewayMock() {
  return (
    <ExampleCard padding="17px 22px">
      <div className={s.gwHead}>
        <PxGlyph pattern={glyphs.escrow} color={indigo} cell={2.5} />
        CUSP gateway
        <span className={s.gwPill}>Planned · OpenAI-compatible</span>
      </div>
      <div className={s.hr} />
      <div className={`${s.gwReq} ${s.mono}`}>
        <span className={s.gwVerb}>POST</span>
        /v1/chat/completions
        <span style={{ marginLeft: "auto", color: "#9a9a9a" }}>open-weight model</span>
      </div>
      {gatewayRows.map((row) => (
        <div key={row.name} className={`${s.gwRow} ${row.on ? s.gwRowOn : ""}`}>
          <span className={s.radio} aria-hidden="true" />
          {row.name}
          <span className={s.gwBond} style={{ marginLeft: "auto" }}>
            USDC bond posted
          </span>
          <span style={{ fontSize: 9, color: "#b0b0b0" }}>Score</span>
          <div className={s.track} />
        </div>
      ))}
      <div className={s.gwReceipt}>
        <div>
          <span className={s.ok} aria-hidden="true" />
          <b>Model check:</b> spot check against reference outputs
        </div>
        <div>
          <span className={s.ok} aria-hidden="true" />
          <b>Payment:</b> signed voucher in a Solana payment channel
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
