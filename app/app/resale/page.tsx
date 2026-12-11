import type { Metadata } from "next";
import { Suspense } from "react";
import { ResaleView } from "@/components/app/resale/ResaleView";

export const metadata: Metadata = { title: "Resale" };

export default function ResalePage() {
  return (
    <Suspense>
      <ResaleView />
    </Suspense>
  );
}
