import type { Metadata } from "next";
import { ProviderPage } from "@/components/app/network/ProviderPage";
import { SHELL_ID } from "@/lib/cusp/route-id";

export const metadata: Metadata = { title: "Provider" };

// One prerendered shell serves every provider: next.config.ts rewrites /app/providers/<authority> here.
export function generateStaticParams() {
  return [{ id: SHELL_ID }];
}

export default function Page() {
  return <ProviderPage />;
}
