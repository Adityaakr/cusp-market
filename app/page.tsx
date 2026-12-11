/**
 * Home page. Sections render in the Verseo template's order; each lives in its
 * own file under components/sections/ so section workers can build them in parallel.
 */
import { ClientLogos } from "@/components/sections/ClientLogos";
import { Examples } from "@/components/sections/Examples";
import { Faq } from "@/components/sections/Faq";
import { Features } from "@/components/sections/Features";
import { FinalCta } from "@/components/sections/FinalCta";
import { Hero } from "@/components/sections/Hero";
import { HowItWorks } from "@/components/sections/HowItWorks";
import { Integrations } from "@/components/sections/Integrations";
import { OpenMarketplace } from "@/components/sections/OpenMarketplace";
import { Pricing } from "@/components/sections/Pricing";
import { ProblemAndDifference } from "@/components/sections/ProblemAndDifference";
import { Results } from "@/components/sections/Results";
import { Testimonials } from "@/components/sections/Testimonials";
import { UseCases } from "@/components/sections/UseCases";

export default function HomePage() {
  return (
    <>
      <Hero />
      <ClientLogos />
      <ProblemAndDifference />
      <Features />
      <UseCases />
      <HowItWorks />
      <Results />
      <Examples />
      <Integrations />
      <OpenMarketplace />
      <Testimonials />
      <Pricing />
      <Faq />
      <FinalCta />
    </>
  );
}
