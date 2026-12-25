import type { Metadata } from "next";
import { BuyGuide } from "@/components/agents-hub/BuyGuide";
import { PageBody, PageHeader } from "@/components/pages/PageHeader";

export const metadata: Metadata = {
  title: "Buy inference from your agent",
  description: "Connect an agent to CUSP over MCP or chat completions, give it a budget it cannot pass, and check the signed receipt on every answer.",
  alternates: { canonical: "/agents/buy", types: { "text/markdown": "/agents/developers.md" } },
};

export default function Page() {
  return (
    <>
      <PageHeader label="Agents / Buy" title="Buy inference from your agent" description="Three steps to a first answer: on a budget you set, with a receipt it checks." />
      <PageBody>
        <BuyGuide />
      </PageBody>
    </>
  );
}
