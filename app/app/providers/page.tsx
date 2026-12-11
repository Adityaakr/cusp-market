import type { Metadata } from "next";
import { ProvidersView } from "@/components/app/providers/ProvidersView";

export const metadata: Metadata = { title: "Providers" };

export default function Page() {
  return <ProvidersView />;
}
