import type { Metadata } from "next";
import { AgentsHub } from "@/components/agents-hub/AgentsHub";
import { PageBody, PageHeader } from "@/components/pages/PageHeader";

export const metadata: Metadata = {
  title: "Agents — CUSP",
  description: "One place for agents on CUSP: connect your agent to buy inference with signed receipts, or let your agent set up a node.",
};

export default function AgentsPage() {
  return (
    <>
      <PageHeader
        label="Agents"
        title="CUSP for agents"
        description="Two paths, one line each. Your agent buys inference and checks every receipt, or it sets up a node and starts serving."
      />
      <PageBody>
        <AgentsHub />
      </PageBody>
    </>
  );
}
