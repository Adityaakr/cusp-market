import type { Metadata } from "next";
import { ProviderTrustView } from "@/components/app/providers/ProviderTrustView";

export const metadata: Metadata = { title: "Provider" };

export default async function ProviderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ProviderTrustView id={id} />;
}
