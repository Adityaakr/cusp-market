import type { Metadata } from "next";
import { LegalPage } from "@/components/pages/LegalPage";
import { termsOfService } from "@/components/pages/legal";

export const metadata: Metadata = {
  title: "Terms of Service — CUSP",
  description: "Placeholder terms of service for CUSP, pending review by counsel.",
};

export default function TermsOfServicePage() {
  return <LegalPage doc={termsOfService} />;
}
