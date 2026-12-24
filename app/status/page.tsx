import type { Metadata } from "next";
import { InnerHero } from "@/components/pages/InnerHero";
import hero from "@/components/pages/InnerHero.module.css";
import { StatusBoard } from "@/components/status/StatusBoard";

export const metadata: Metadata = {
  title: "Status — CUSP",
  description: "Live status of the CUSP API, provider directory, payments and receipt anchoring.",
};

export default function StatusPage() {
  return (
    <InnerHero eyebrow="status" title="System status" description="Live from the CUSP API: components, live endpoints per model and the last hour of traffic.">
      <div className={hero.surfaceCard}>
        <StatusBoard />
      </div>
    </InnerHero>
  );
}
