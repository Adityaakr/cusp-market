import type { Metadata } from "next";
import { OverviewView } from "@/components/app/overview/OverviewView";

// The page's headline, in the tab and on shared links.
const title = "CUSP: One API for open models. Every answer, signed and timed.";

export const metadata: Metadata = {
  title: { absolute: title },
  openGraph: { type: "website", siteName: "CUSP", title },
  twitter: { card: "summary_large_image", title },
};

export default function OverviewPage() {
  return <OverviewView />;
}
