import type { Metadata } from "next";
import { AgentsHub } from "@/components/agents-hub/AgentsHub";
import { PageBody, PageHeader } from "@/components/pages/PageHeader";

export const metadata: Metadata = {
  title: "CUSP for agents",
  description: "Let your agent set up a CUSP provider node, or buy inference with a signed receipt on every answer. One prompt each; for agents, start at /cusp-agents.md.",
  alternates: { canonical: "/cusp-agents", types: { "text/markdown": "/cusp-agents.md" } },
};

export default function CuspAgentsPage() {
  return (
    <>
      <PageHeader
        label="Agents"
        title="CUSP for agents"
        description="Two sections, one prompt each. Your agent sets up a node and starts serving, or it buys inference and checks every receipt."
      />
      <PageBody>
        <AgentsHub />
      </PageBody>
    </>
  );
}
