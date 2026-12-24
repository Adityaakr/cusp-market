import type { Metadata } from "next";
import { PageBody, PageHeader } from "@/components/pages/PageHeader";
import { StatusBoard } from "@/components/status/StatusBoard";

export const metadata: Metadata = {
  title: "Status — CUSP",
  description: "Live status of the CUSP API, provider directory, payments and receipt anchoring.",
};

export default function StatusPage() {
  return (
    <>
      <PageHeader
        label="Status"
        title="System status"
        description="Live from the CUSP API: components, live endpoints per model and the last hour of traffic."
      />
      <PageBody narrow>
        <StatusBoard />
      </PageBody>
    </>
  );
}
