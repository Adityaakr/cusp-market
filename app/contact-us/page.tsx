import type { Metadata } from "next";
import { ContactCard } from "@/components/pages/ContactCard";
import { InnerHero } from "@/components/pages/InnerHero";
import { FinalCta } from "@/components/sections/FinalCta";
import { Testimonials } from "@/components/sections/Testimonials";

export const metadata: Metadata = {
  title: "Contact CUSP",
  description: "Developers, providers and model developers: talk to CUSP about calling, serving or funding open models on the devnet beta.",
};

export default function ContactPage() {
  return (
    <>
      <InnerHero
        eyebrow="contact"
        title="Contact Us"
        description="Developers with inference bills, operators with idle GPUs and labs that ship open models: tell us what you run or build, and we’ll help you get set up on devnet."
        roomy
      >
        <ContactCard />
      </InnerHero>
      <Testimonials />
      <FinalCta />
    </>
  );
}
