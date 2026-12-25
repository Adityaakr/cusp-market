import type { Metadata } from "next";
import { AgentPage } from "@/components/app/agents/AgentPage";
import { SHELL_ID } from "@/lib/cusp/route-id";

export const metadata: Metadata = { title: "Agent" };

// One prerendered shell serves every registered agent: next.config.ts rewrites /app/agents/<agent key> here.
export function generateStaticParams() {
  return [{ id: SHELL_ID }];
}

export default function Page() {
  return <AgentPage />;
}
