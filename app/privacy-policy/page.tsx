import type { Metadata } from "next";
import { LegalPage } from "@/components/pages/LegalPage";
import { privacyPolicy } from "@/components/pages/legal";

export const metadata: Metadata = {
  title: "Privacy Policy — CUSP",
  description: "Placeholder privacy policy for CUSP, pending review by counsel.",
};

export default function PrivacyPolicyPage() {
  return <LegalPage doc={privacyPolicy} />;
}
