import type { Metadata } from "next";
import { ShellRoute } from "@/components/app/ShellRoute";
import { SHELL_ID } from "@/lib/cusp/route-id";

export const metadata: Metadata = { title: "Provider" };

// One prerendered shell serves every provider: next.config.ts rewrites /app/providers/<id> here and the page
// reads the id from the URL in the browser (components/app/ShellRoute.tsx).
export function generateStaticParams() {
  return [{ id: SHELL_ID }];
}

export default function ProviderPage() {
  return <ShellRoute kind="provider" />;
}
