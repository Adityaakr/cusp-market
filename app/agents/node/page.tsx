import type { Metadata } from "next";
import { NodeGuide } from "@/components/agents-hub/NodeGuide";
import { PageBody, PageHeader } from "@/components/pages/PageHeader";

export const metadata: Metadata = {
  title: "Let your agent run a node",
  description: "One line for your agent: it checks the machine, installs cusp-node, serves a model that fits and passes the checks, asking before each step that matters.",
  alternates: { canonical: "/agents/node", types: { "text/markdown": "/agents/providers.md" } },
};

export default function Page() {
  return (
    <>
      <PageHeader label="Agents / Node" title="Let your agent run a node" description="One line to start. Your agent does the setup and asks before anything that matters." />
      <PageBody>
        <NodeGuide />
      </PageBody>
    </>
  );
}
