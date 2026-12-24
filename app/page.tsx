/**
 * Home page. Sections render in the Verseo template's order, rewritten for the open inference marketplace
 * (docs/spec.md); each lives in its own file under components/sections/.
 */
import { Agents } from "@/components/sections/Agents";
import { ClientLogos } from "@/components/sections/ClientLogos";
import { Examples } from "@/components/sections/Examples";
import { Faq } from "@/components/sections/Faq";
import { Features } from "@/components/sections/Features";
import { FinalCta } from "@/components/sections/FinalCta";
import { Hero } from "@/components/sections/Hero";
import { HowItWorks } from "@/components/sections/HowItWorks";
import { Integrations } from "@/components/sections/Integrations";
import { Pricing } from "@/components/sections/Pricing";
import { ProblemAndDifference } from "@/components/sections/ProblemAndDifference";
import { Results } from "@/components/sections/Results";
import { RunANode } from "@/components/sections/RunANode";
import { Testimonials } from "@/components/sections/Testimonials";
import { UseCases } from "@/components/sections/UseCases";

export default function HomePage() {
  return (
    <>
      <Hero />
      <ClientLogos />
      <ProblemAndDifference />
      <Features />
      <Agents />
      <UseCases />
      <HowItWorks />
      <Results />
      <Examples />
      <Integrations />
      <RunANode />
      <Testimonials />
      <Pricing />
      <Faq />
      <FinalCta />
    </>
  );
}
