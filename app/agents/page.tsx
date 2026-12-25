import type { Metadata } from "next";
import { AgentsHub } from "@/components/agents-hub/AgentsHub";
import { PageBody, PageHeader } from "@/components/pages/PageHeader";

export const metadata: Metadata = {
  title: "CUSP for agents",
  description: "Let your agent buy inference on a budget it cannot pass, with a signed receipt on every answer, or set up a CUSP provider node. For agents, start at /agents.md.",
  alternates: { canonical: "/agents", types: { "text/markdown": "/agents.md" } },
};

export default function CuspAgentsPage() {
  return (
    <>
      <PageHeader label="Agents" title="CUSP for agents" description="Your agent can buy inference here, or run a node that sells it. Pick one." />
      <PageBody>
        <AgentsHub />
      </PageBody>
    </>
  );
}
