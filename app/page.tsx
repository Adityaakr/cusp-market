/**
 * Home page: the hero and the live network, then the market in order: live results, one API, receipts, running a
 * node, the three sides, agents, pricing and questions. Each section lives under components/sections/home/.
 */
import { FinalCta } from "@/components/sections/FinalCta";
import { Hero } from "@/components/sections/Hero";
import { AgentsList } from "@/components/sections/home/AgentsList";
import { Faq } from "@/components/sections/home/Faq";
import { OneApi } from "@/components/sections/home/OneApi";
import { Pricing } from "@/components/sections/home/Pricing";
import { LiveResults, RunANode, Verification } from "@/components/sections/home/Sections";
import { Sides } from "@/components/sections/home/Sides";
import { Strip } from "@/components/sections/home/Strip";

export default function HomePage() {
  return (
    <>
      <Hero />
      <Strip />
      <LiveResults />
      <OneApi />
      <Verification />
      <RunANode />
      <Sides />
      <AgentsList />
      <Pricing />
      <Faq />
      <FinalCta />
    </>
  );
}
