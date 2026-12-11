/**
 * Open Marketplace (new CUSP section, placed right after Integrations).
 * The add-ons from the product brief: CUSP's answer to the Solana Foundation
 * Request for Startups item "an open marketplace for AI inference with payment
 * channels, provider reputation and proof of which model served a request".
 * Built from two native template patterns: one Examples card (the gateway, with a
 * mockup) over a Features-style card grid for the other five add-ons.
 *
 * Content rule: nothing here is live. Items the product doc describes but has not
 * built are marked "Planned"; the open-source funding route, which the doc does not
 * describe, is marked "Roadmap". Third parties appear only as the doc attributes them.
 */
import { Appear } from "@/components/ui/Appear";
import { CornerBrackets } from "@/components/ui/Card";
import { Section } from "@/components/ui/Section";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { GatewayMock, mockupSize } from "./product/mockups/Mockups";
import { PixelIcon, pixelTone, type PixelIconName } from "./product/PixelIcon";
import { ScaleToFit } from "./product/ScaleToFit";
import { SectionFrame, sectionFrameInner } from "./product/SectionFrame";
import { ShowcaseCard } from "./product/ShowcaseCard";
import cardStyles from "./product/ShowcaseCard.module.css";
import examplesStyles from "./product/Examples.module.css";
import styles from "./product/OpenMarketplace.module.css";

/** Anchor id for this section (kept local so the shared lib/site.ts stays untouched). */
export const openMarketplaceId = "open-marketplace";

type Status = "Planned" | "Roadmap";

function StatusPill({ status }: { status: Status }) {
  return (
    <span className={cardStyles.status}>
      <span className={cardStyles.statusDot} aria-hidden="true" />
      {status}
    </span>
  );
}

const addOns: {
  icon: PixelIconName;
  color: string;
  title: string;
  body: string;
  note: string;
  status: Status;
}[] = [
  {
    icon: 4,
    color: pixelTone.green,
    title: "Open, bonded entry",
    body: "Providers join by registering an endpoint and posting a USDC bond, with no central listing process. A missed delivery is refunded and paid for from the bond.",
    note: "The registry holds providers, endpoints, models and bonds.",
    status: "Planned",
  },
  {
    icon: 1,
    color: pixelTone.violet,
    title: "Verified inference",
    body: "Check which model actually served a request: random spot checks against reference outputs, plus hardware attestation where a provider offers it.",
    note: "Output tests alone are unreliable, so the bond carries the weight.",
    status: "Planned",
  },
  {
    icon: 2,
    color: pixelTone.blue,
    title: "Reputation from the Score",
    body: "The CUSP Score tracks each provider’s share delivered, uptime, latency and spot check pass rate, so useful services earn a public reputation.",
    note: "The Score logger starts first, against public x402 endpoints.",
    status: "Planned",
  },
  {
    icon: 3,
    color: pixelTone.yellow,
    title: "Payment-channel settlement",
    body: "Frequent inference usage settles through Solana payment channels as signed vouchers, claimed onchain in batches, while CUSP handles identity, reputation and verification.",
    note: "If claim tokens do not fit the channel program, a CUSP gateway burns claims against vouchers.",
    status: "Planned",
  },
  {
    icon: 2,
    color: pixelTone.violet,
    title: "Funding for open models",
    body: "Usage tracked per model could give open-source model developers a route to funding their next release.",
    note: "An idea for later, not part of the product today.",
    status: "Roadmap",
  },
];

export function OpenMarketplace() {
  return (
    <Section id={openMarketplaceId} label="Open marketplace" innerClassName={sectionFrameInner}>
      <SectionFrame />
      <div className={examplesStyles.content}>
        <SectionHeader
          eyebrow="open marketplace"
          title={
            <>
              An open marketplace <br />
              for AI inference
            </>
          }
          description={
            <>
              Choose, verify and pay inference providers through one interface.
              <br className={examplesStyles.br} /> These add-ons are planned on top of the claim market; none is live
              yet.
            </>
          }
        />

        <ul className={cardStyles.list}>
          <ShowcaseCard
            icon={3}
            iconColor={pixelTone.blue}
            title="One gateway to every provider"
            body="One OpenAI-compatible endpoint to choose a model and provider, check what served each request, and pay per call. Claims redeem through the same gateway."
            tags={["Access", "Pricing", "Redemption"]}
            caption="One interface, many bonded providers"
            status={<StatusPill status="Planned" />}
            imageLabel="Planned CUSP gateway: one OpenAI-compatible request routed to one of several bonded provider endpoints, with a spot check and a payment-channel voucher per request."
            image={
              <ScaleToFit
                width={mockupSize.example.width}
                height={mockupSize.example.height}
                fit="width"
                align="bottom"
                max={1.1}
              >
                <GatewayMock />
              </ScaleToFit>
            }
          />
        </ul>

        <ul className={styles.grid}>
          {addOns.map((item, i) => (
            <Appear key={item.title} as="li" y={40} delay={(i % 3) * 0.1} className={styles.cell}>
              <CornerBrackets />
              <article className={styles.card}>
                <div className={styles.iconRow}>
                  <PixelIcon name={item.icon} size={32} color={item.color} />
                  <StatusPill status={item.status} />
                </div>
                <div className={styles.copy}>
                  <h3 className="t-title-24">{item.title}</h3>
                  <p className={`t-body-15 ${styles.body}`}>{item.body}</p>
                  <p className="t-body-12">{item.note}</p>
                </div>
              </article>
            </Appear>
          ))}
        </ul>
      </div>
    </Section>
  );
}
