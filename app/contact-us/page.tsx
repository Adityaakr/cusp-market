import type { Metadata } from "next";
import { ContactCard } from "@/components/pages/ContactCard";
import { InnerHero } from "@/components/pages/InnerHero";
import { FinalCta } from "@/components/sections/FinalCta";
import { Testimonials } from "@/components/sections/Testimonials";

export const metadata: Metadata = {
  title: "Contact CUSP",
  description: "Providers and buyers: talk to CUSP about the devnet pilot for prepaid, bonded inference claims on Solana.",
};

export default function ContactPage() {
  return (
    <>
      <InnerHero
        eyebrow="contact"
        title="Contact Us"
        description="Providers with idle capacity and buyers with inference bills: tell us what you run or spend, and we’ll follow up about the devnet pilot."
        roomy
      >
        <ContactCard />
      </InnerHero>
      <Testimonials />
      <FinalCta />
    </>
  );
}
