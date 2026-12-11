import type { Metadata } from "next";
import { MarketView } from "@/components/app/market/MarketView";

export const metadata: Metadata = { title: { absolute: "Market · CUSP app" } };

export default function MarketPage() {
  return <MarketView />;
}
