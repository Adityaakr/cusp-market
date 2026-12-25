/**
 * Home page. The top is the current design: the hero with the live network chip and the timing sheet. Below it, the
 * sections the site had before that design, in their original order, styling and motion, inside a `cusp-legacy` scope
 * that gives them their original tokens (app/tokens.css).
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
import { NodeSetup } from "@/components/sections/node/NodeSetup";
import { Pricing } from "@/components/sections/Pricing";
import { ProblemAndDifference } from "@/components/sections/ProblemAndDifference";
import { Results } from "@/components/sections/Results";
import { Testimonials } from "@/components/sections/Testimonials";
import { UseCases } from "@/components/sections/UseCases";

export default function HomePage() {
  return (
    <>
      <Hero />
      <div className="cusp-legacy">
        <ClientLogos />
        <ProblemAndDifference />
        <Features />
        <Agents />
        <UseCases />
        <HowItWorks />
        <Results />
        <Examples />
        <Integrations />
        <Testimonials />
        <Pricing />
        <Faq />
        <FinalCta />
        <NodeSetup />
      </div>
    </>
  );
}
