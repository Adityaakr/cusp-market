/**
 * Open Marketplace (new CUSP section, placed right after Integrations).
 * The add-ons from the product brief: CUSP's answer to the Solana Foundation
 * Request for Startups item "an open marketplace for AI inference with payment
 * channels, provider reputation and proof of which model served a request".
 * Built from two native template patterns: one Examples card (the gateway, with a
 * mockup) over a Features-style card grid for the other five add-ons.
 *
 * Content rule: nothing here is on a public network. "Built" means the CUSP program and
 * gateway implement it and the local stack (scripts/e2e.sh) exercises it, before any audit;
 * "Partly built" says which half exists; "Planned" is not built. Third parties appear only
 * as the doc attributes them.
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

type Status = "Built" | "Partly built" | "Planned";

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
    body: "Providers join by registering an endpoint and posting a USDC bond, with no central listing process. A missed delivery is refunded from escrow and paid for from the bond.",
    note: "The program's registry holds providers, endpoints, models and bonds.",
    status: "Built",
  },
  {
    icon: 1,
    color: pixelTone.violet,
    title: "Verified inference",
    body: "Spot checks compare sampled responses with reference outputs for the declared model, and each provider's page splits what CUSP measured from what the provider only declares.",
    note: "One CUSP attestor runs the checks today. Hardware attestation is shown as declared until CUSP verifies quotes.",
    status: "Partly built",
  },
  {
    icon: 2,
    color: pixelTone.blue,
    title: "Reputation from the Score",
    body: "The program computes each provider's Score from share delivered, uptime, latency and spot checks passed, so a record builds from the day it registers and cannot be backdated.",
    note: "Uptime, latency and spot checks come from the CUSP attestor.",
    status: "Built",
  },
  {
    icon: 3,
    color: pixelTone.yellow,
    title: "Payment-channel settlement",
    body: "Each request carries a voucher signed by the buyer's session key. The provider claims the latest voucher on chain, so tokens settle in batches instead of one transaction per call.",
    note: "Pay-as-you-go spot payments over x402 come with the spot gateway.",
    status: "Built",
  },
  {
    icon: 2,
    color: pixelTone.violet,
    title: "Royalties for open models",
    body: "Each registered model names its developer's wallet and a fee share. Part of the fee on every primary sale is paid to that wallet on chain.",
    note: "The share is set per model, under a cap in the program's config.",
    status: "Built",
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
              <br className={examplesStyles.br} /> Built and tested on a local Solana validator, before audit. None is on a public network
              yet.
            </>
          }
        />

        <ul className={cardStyles.list}>
          <ShowcaseCard
            icon={3}
            iconColor={pixelTone.blue}
            title="One gateway to every provider"
            body="One OpenAI-compatible endpoint to choose a model and provider, get a provider-signed receipt for each request, and pay by voucher. Reserved claims redeem through the same gateway."
            tags={["Access", "Pricing", "Redemption"]}
            caption="One interface, many bonded providers"
            status={<StatusPill status="Built" />}
            imageLabel="CUSP gateway: one OpenAI-compatible request routed to one of several bonded provider endpoints, paid with a payment-channel voucher and answered with a signed receipt."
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
