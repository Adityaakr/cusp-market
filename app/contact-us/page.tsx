import type { Metadata } from "next";
import { ContactCard } from "@/components/pages/ContactCard";
import { PageBody, PageHeader } from "@/components/pages/PageHeader";
import { ClosingBand } from "@/components/pages/ClosingBand";

export const metadata: Metadata = {
  title: "Contact CUSP",
  description: "Developers, providers and model developers: talk to CUSP about calling, serving or funding open models.",
};

export default function ContactPage() {
  return (
    <>
      <PageHeader
        label="Contact"
        title="Contact us"
        description="Developers with inference bills, operators with idle GPUs and labs that ship open models: tell us what you run or build, and we’ll help you get set up."
      />
      <PageBody>
        <ContactCard />
      </PageBody>
      <ClosingBand />
    </>
  );
}
