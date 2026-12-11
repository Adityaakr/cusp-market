import type { Metadata } from "next";
import { ProviderView } from "@/components/app/provider/ProviderView";

export const metadata: Metadata = { title: "Provider" };

export default function Page() {
  return <ProviderView />;
}
