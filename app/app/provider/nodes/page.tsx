import type { Metadata } from "next";
import { Suspense } from "react";
import { ProviderNodesView } from "@/components/app/provider/ProviderViews";

export const metadata: Metadata = { title: "Nodes" };

export default function Page() {
  // The provider comes from the connected wallet or ?provider=, known only in the browser.
  return (
    <Suspense>
      <ProviderNodesView />
    </Suspense>
  );
}
