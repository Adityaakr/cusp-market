import type { Metadata } from "next";
import { Suspense } from "react";
import { ProviderReferralsView } from "@/components/app/provider/ProviderViews";

export const metadata: Metadata = { title: "Referrals" };

export default function Page() {
  // The provider comes from the connected wallet or ?provider=, known only in the browser.
  return (
    <Suspense>
      <ProviderReferralsView />
    </Suspense>
  );
}
