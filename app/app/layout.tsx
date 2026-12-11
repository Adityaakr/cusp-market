import type { Metadata } from "next";
import type { ReactNode } from "react";
import { AppShell } from "@/components/app/AppShell";

export const metadata: Metadata = {
  title: { default: "CUSP app: market", template: "%s · CUSP app" },
  description: "Bid on inference blocks, redeem claims through the gateway, resell what you do not use, and run a bonded provider.",
};

export default function AppLayout({ children }: { children: ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
