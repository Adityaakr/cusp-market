import type { Metadata } from "next";
import { PageBody, PageHeader } from "@/components/pages/PageHeader";
import { Button } from "@/components/ui/Button";
import { VerificationPage } from "@/components/verification/VerificationPage";
import { brand } from "@/lib/site";

const title = "How verification works";
const description = "Check a real CUSP receipt in your browser, down to the root on Solana. What signed receipts, anchors and stake prove today, their limits, and what is coming.";

export const metadata: Metadata = {
  title: `${title} — ${brand.name}`,
  description,
  alternates: { canonical: "/verification" },
  openGraph: { type: "website", siteName: brand.name, title, description },
  twitter: { card: "summary_large_image", title, description },
};

export default function Page() {
  return (
    <>
      <PageHeader
        label="Verification"
        title={title}
        description="Every answer on CUSP comes with a receipt you can check without taking our word for it. Here is a real one, what it proves today, and what it does not prove yet."
        aside={
          <Button href="#check" arrow>
            Check a receipt
          </Button>
        }
      />
      <PageBody>
        <VerificationPage />
      </PageBody>
    </>
  );
}
