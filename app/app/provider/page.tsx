import type { Metadata } from "next";
import { Suspense } from "react";
import { ProviderActivityView } from "@/components/app/provider/ProviderViews";

export const metadata: Metadata = { title: "Provider activity" };

export default function Page() {
  // The provider comes from the connected wallet or ?provider=, known only in the browser.
  return (
    <Suspense>
      <ProviderActivityView />
    </Suspense>
  );
}
