import type { Metadata } from "next";
import { OverviewView } from "@/components/app/overview/OverviewView";

export const metadata: Metadata = { title: { absolute: "CUSP app" } };

export default function OverviewPage() {
  return <OverviewView />;
}
