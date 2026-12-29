import type { Metadata } from "next";
import { PageBody, PageHeader } from "@/components/pages/PageHeader";
import { StatsBoard } from "@/components/stats/StatsBoard";

export const metadata: Metadata = {
  title: "Stats — CUSP",
  description: "Every public figure of CUSP: requests, tokens, wallets, payments, providers and transactions on Solana, with our own tests counted apart.",
};

export default function StatsPage() {
  return (
    <>
      <PageHeader label="Stats" title="CUSP in numbers" description="Everything the network has done so far. What users did and what our own checks and tests did are always counted apart." />
      <PageBody>
        <StatsBoard />
      </PageBody>
    </>
  );
}
