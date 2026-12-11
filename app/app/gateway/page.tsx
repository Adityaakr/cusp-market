import type { Metadata } from "next";
import { Suspense } from "react";
import { GatewayView } from "@/components/app/gateway/GatewayView";

export const metadata: Metadata = { title: "Gateway" };

export default function GatewayPage() {
  return (
    <Suspense>
      <GatewayView />
    </Suspense>
  );
}
